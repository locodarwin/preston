package asking

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/llm"
	"github.com/locodarwin/preston/server/internal/syncer"
)

const (
	// maxAsked is how long the words may be, in characters.
	maxAsked = 1000
	// closest is how many notes are close in meaning at most.
	closest = 8
	// closeEnough is how near one is at least, and nearBest how near next to the best one.
	closeEnough, nearBest = 0.2, 0.75
)

// CloseNote is a note close in meaning to what was asked.
type CloseNote struct {
	NoteID string
	// Words are its closest paragraph, and Link names that for a link.
	Words, Link string
}

// Close finds the notes that are close in meaning to some words, among those someone sees in
// a notebook, or in a subnotebook of it.
func (s *Service) Close(ctx context.Context, userID, notebookID, subnotebookID, words string) ([]CloseNote, error) {
	p, in, err := s.ready(ctx, userID, notebookID, subnotebookID, &words)
	if err != nil {
		return nil, err
	}
	if !p.Meaning.Set() {
		return nil, errOff
	}
	if !s.looks.Allow(userID) {
		return nil, errOften
	}
	done, ok := s.busy.take(userID)
	if !ok {
		return nil, errBusy
	}
	defer done()
	want, err := s.meaningOf(ctx, p, words)
	if err != nil {
		return nil, plain(err)
	}
	found, err := s.nearest(ctx, p, in, want, 200)
	if err != nil {
		return nil, err
	}
	// The best of each note.
	var best []ref
	seen := map[string]bool{}
	for _, r := range found {
		if r.score < closeEnough || r.score < nearBest*found[0].score || len(best) == closest {
			break
		}
		if !seen[r.note] {
			seen[r.note], best = true, append(best, r)
		}
	}
	// Their words, as whoever asks sees the notes now.
	texts, err := s.texts(ctx, in, best)
	if err != nil {
		return nil, err
	}
	out := []CloseNote{}
	for _, r := range best {
		t, ok := texts[r.key()]
		if !ok {
			continue
		}
		c := CloseNote{NoteID: r.note}
		if at := t.about(words); at >= 0 {
			c.Words, c.Link = t.Paragraphs[at].Text, t.Paragraphs[at].Link
		}
		out = append(out, c)
	}
	return out, nil
}

var (
	errOften = apperr.New(apperr.TooMany, "You have asked a lot in a short time. Wait a minute and try again.")
	errBusy  = apperr.New(apperr.TooMany, "The language model has enough to do right now. Try again in a moment.")
)

// ready checks what is looked for, and says among which notes.
func (s *Service) ready(ctx context.Context, userID, notebookID, subnotebookID string, words *string) (Places, syncer.Asking, error) {
	if *words = strings.TrimSpace(*words); *words == "" {
		return Places{}, syncer.Asking{}, invalid("words", "Look for something first.")
	}
	if utf8.RuneCountInString(*words) > maxAsked {
		return Places{}, syncer.Asking{}, invalid("words", "That is too long. Say it in %d characters at most.", maxAsked)
	}
	p, err := s.places(ctx)
	if err != nil {
		return p, syncer.Asking{}, err
	}
	if p.To() == "" {
		return p, syncer.Asking{}, errOff
	}
	if err := s.on(ctx, userID, notebookID, p); err != nil {
		return p, syncer.Asking{}, err
	}
	return p, syncer.Asking{UserID: userID, NotebookID: notebookID, Subnotebook: subnotebookID, To: p.To()}, nil
}

// on is whether a notebook that someone is in is turned on.
func (s *Service) on(ctx context.Context, userID, notebookID string, p Places) error {
	if _, err := s.sync.RoleIn(ctx, userID, notebookID); err != nil {
		return err
	}
	st, err := s.State(ctx, userID)
	if err != nil {
		return err
	}
	for _, n := range st.Notebooks {
		if n.ID == notebookID && n.On {
			return nil
		}
	}
	return apperr.New(apperr.Forbidden, "The language model may not read this notebook. An owner of it can turn it on in Settings, Language model.")
}

// plain is an error of the address as an answer: its words, as something that is not there now.
func plain(err error) error {
	var said *llm.Error
	if errors.As(err, &said) {
		return apperr.New(apperr.Unavailable, "%s", said.Message)
	}
	return err
}

func (s *Service) meaningOf(ctx context.Context, p Places, words string) ([]float32, error) {
	v, err := s.model.Embed(ctx, p.Meaning, []string{toEmbed(p.Meaning.Model, words, true)})
	if err != nil {
		return nil, err
	}
	return unit(v[0]), nil
}

// ref names a passage by its note and its words, and says how well it fits.
type ref struct {
	note, hash string
	score      float64
}

func (r ref) key() [2]string { return [2]string{r.note, r.hash} }

func byScore(a, b ref) int {
	return cmp.Or(cmp.Compare(b.score, a.score), cmp.Compare(a.note, b.note), cmp.Compare(a.hash, b.hash))
}

// nearest are the most passages at most that are nearest in meaning, the nearest first. The
// vectors come from the database a few notes at a time, and none stay.
func (s *Service) nearest(ctx context.Context, p Places, a syncer.Asking, want []float32, most int) ([]ref, error) {
	var out []ref
	ids, err := s.sync.AskedIDs(ctx, a, nil)
	if err != nil {
		return nil, err
	}
	err = s.sync.Passages(ctx, ids, cutBy+p.Meaning.Model, func(x syncer.Passage) {
		score := near(want, x.Vector)
		if len(out) >= 2*most {
			slices.SortFunc(out, byScore)
			out = out[:most]
		}
		if len(out) < most || score > out[most-1].score {
			out = append(out, ref{x.Note, x.Hash, score})
		}
	})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(out, byScore)
	return out[:min(most, len(out))], nil
}

// texts are the passages themselves, read from the notes as they are at this moment, for
// whoever asks. What they don't see any more, or what may no longer be sent, is not there.
func (s *Service) texts(ctx context.Context, a syncer.Asking, refs []ref) (map[[2]string]passage, error) {
	out := map[[2]string]passage{}
	want := map[[2]string]bool{}
	for _, r := range refs {
		want[r.key()] = true
	}
	ids := []string{}
	for _, r := range refs {
		if !slices.Contains(ids, r.note) {
			ids = append(ids, r.note)
		}
	}
	fields, err := s.sync.FieldsOn(ctx, ids)
	if err != nil {
		return nil, err
	}
	if err := s.sync.AskedNotes(ctx, a, ids, func(n syncer.AskedNote) {
		n.Fields = fields[n.ID]
		for _, x := range cut(n) {
			if key := [2]string{n.ID, x.Hash()}; want[key] {
				out[key] = x
			}
		}
	}); err != nil {
		return nil, err
	}
	return out, nil
}
