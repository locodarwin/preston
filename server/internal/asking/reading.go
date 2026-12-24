package asking

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/locodarwin/preston/server/internal/llm"
	"github.com/locodarwin/preston/server/internal/ratelimit"
	"github.com/locodarwin/preston/server/internal/syncer"
)

const (
	// noteRests is how long nobody has changed a note when it is read.
	noteRests = 2 * time.Minute
	// lookEvery is how often there may be notes to read.
	lookEvery = time.Minute
	// notesAtOnce is how many are fetched at a time, and textsAtOnce how many passages are
	// sent in one request, which a small computer answers in seconds.
	notesAtOnce = 20
	textsAtOnce = 16
	// longestWait is how long an address that doesn't answer is left alone at most.
	longestWait = 30 * time.Minute
	// cutBy changes when notes are cut or kept in another way, which has all of them read again.
	cutBy = "1 "
)

// Wake has the notes that changed read now.
func (s *Service) Wake() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Run reads notes for what they mean, a while after each has changed, until ctx ends. It is
// alone at that, one request after another, and nothing waits for it.
func (s *Service) Run(ctx context.Context) {
	wait, forgot := lookEvery, time.Time{}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-s.wake:
			wait = lookEvery
		}
		if time.Since(forgot) > time.Hour {
			if err := s.forget(ctx); err != nil && ctx.Err() == nil {
				s.log.Error("letting go of what notes mean", "err", err)
			}
			forgot = time.Now()
		}
		n, err := s.readDue(ctx)
		var said *llm.Error
		switch {
		case ctx.Err() != nil:
			return
		case err == nil:
			wait = lookEvery
			s.setTrouble("")
			if n > 0 {
				s.log.Info("read notes for what they mean", "notes", n)
			}
		case errors.As(err, &said):
			// What it said is for the admin, and may have words of a note in it.
			s.setTrouble(said.Message)
			wait = min(2*wait, longestWait)
			s.log.Warn("the language model did not say what notes mean", "again_in", wait.String())
		default:
			wait = min(2*wait, longestWait)
			s.log.Error("reading notes for what they mean", "err", err)
		}
		timer.Reset(wait)
	}
}

func (s *Service) forget(ctx context.Context) error {
	p, err := s.places(ctx)
	if err != nil {
		return err
	}
	return s.sync.ForgetUnsendable(ctx, p.To())
}

// readDue reads the notes that have changed and rested since.
func (s *Service) readDue(ctx context.Context) (int, error) {
	// Each once, whatever the database makes of the time a note was changed.
	seen := map[string]bool{}
	read := 0
	for {
		// Anew each time: the settings may have changed meanwhile.
		p, err := s.places(ctx)
		if err != nil || !p.Meaning.Set() {
			return read, err
		}
		due, err := s.sync.UnreadNotes(ctx, p.To(), cutBy+p.Meaning.Model, time.Now().Add(-s.rest).UTC(), notesAtOnce)
		if err != nil || len(due) == 0 {
			return read, err
		}
		for _, n := range due {
			if seen[n.ID] {
				return read, nil
			}
			seen[n.ID] = true
			if err := s.read(ctx, p, n); err != nil {
				return read, err
			}
			read++
		}
	}
}

// read keeps what the passages of a note mean, asking only for those that changed.
func (s *Service) read(ctx context.Context, p Places, n syncer.Unread) error {
	at, model := time.Now().UTC(), cutBy+p.Meaning.Model
	known := map[string][]byte{}
	if err := s.sync.Passages(ctx, []string{n.ID}, model, func(p syncer.Passage) {
		known[p.Hash] = slices.Clone(p.Vector)
	}); err != nil {
		return err
	}
	all := cut(n.AskedNote)
	var hashes, texts []string
	for _, x := range all {
		if h := x.Hash(); known[h] == nil && !slices.Contains(hashes, h) {
			hashes, texts = append(hashes, h), append(texts, toEmbed(p.Meaning.Model, x.Text(), false))
		}
	}
	for i := 0; i < len(texts); i += textsAtOnce {
		// It may have been turned off, or the note thrown away, since the last ones went.
		if may, err := s.sync.StillSendable(ctx, p.To(), n.ID); err != nil {
			return err
		} else if !may {
			break
		}
		some := texts[i:min(i+textsAtOnce, len(texts))]
		vectors, err := s.embed(ctx, p.Meaning, some)
		if err != nil {
			return err
		}
		for j, v := range vectors {
			if v != nil {
				known[hashes[i+j]] = pack(v)
			}
		}
	}
	var keep []syncer.Passage
	for _, x := range all {
		if v := known[x.Hash()]; v != nil {
			keep = append(keep, syncer.Passage{Place: x.Place, Hash: x.Hash(), Vector: v})
		}
	}
	return s.sync.KeepPassages(ctx, p.To(), model, n, at, keep)
}

// embed is what some texts mean. One that the model refuses, for its length say, has none,
// so that the notes after it are still read: but only where the model answers to another.
func (s *Service) embed(ctx context.Context, at llm.Place, texts []string) ([][]float32, error) {
	vectors, err := s.model.Embed(ctx, at, texts)
	var said *llm.Error
	if err == nil || !errors.As(err, &said) || !said.Refused {
		return vectors, err
	}
	if _, probe := s.model.Embed(ctx, at, []string{"A note about apples"}); probe != nil {
		return nil, err
	}
	vectors = make([][]float32, len(texts))
	for i, text := range texts {
		one, err := s.model.Embed(ctx, at, []string{text})
		switch {
		case err == nil:
			vectors[i] = one[0]
		case errors.As(err, &said) && said.Refused:
		default:
			return nil, err
		}
	}
	return vectors, nil
}

// ReadNow reads what is due however lately it changed, for tests.
func (s *Service) ReadNow(ctx context.Context) error {
	s.rest = -time.Second
	if _, err := s.readDue(ctx); err != nil {
		return fmt.Errorf("reading: %w", err)
	}
	return nil
}

// AsOftenAsTheyLike takes away how often people may ask, for tests.
func (s *Service) AsOftenAsTheyLike() {
	s.often, s.looks = ratelimit.New(1e6, 1e6), ratelimit.New(1e6, 1e6)
}
