package syncer

// What became of the rows a device has and the server did not send it, once
// the database was restored from a backup: lost with the restore, or there and
// not the person's to see. The device keeps the words of the first kind in
// Recovered text, and of the others only what the person wrote themselves.

import (
	"context"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/store"
)

// MaxHeld is how many rows one question may name.
const MaxHeld = 2_000

// HeldRow is a row on a device, with the clocks its fields have there.
type HeldRow struct {
	Entity string   `json:"entity"`
	ID     string   `json:"id"`
	Clocks []string `json:"clocks"`
}

// Held is the answer.
type Held struct {
	// Notebook says whether the person is in the notebook: HeldOpen,
	// HeldClosed or HeldUnknown.
	Notebook string `json:"notebook"`
	// Members is whether they see what belongs to the notebook itself.
	Members bool `json:"members"`
	// Behind is whether the backup had all that the device's copy did: what is
	// not here now was deleted before, and nothing of it was lost.
	Behind bool `json:"behind"`
	// Since is when the oldest of the backups was made that the database went back
	// to since the copy was: what was written after that may be lost. Left out when
	// that is not known.
	Since *time.Time `json:"since,omitempty"`
	// Closed are the IDs of the rows that are there and not theirs to see.
	Closed []string `json:"closed"`
}

// What Held.Notebook says. A notebook that is gone, one that never was, and one
// that is there but that the caller has shown no row of, are all unknown.
const (
	HeldOpen    = "open"
	HeldClosed  = "closed"
	HeldUnknown = "unknown"
)

// Held says what became of rows a device has, whose copy of the notebook came
// with a sync epoch and is up to a change number. An ID alone proves nothing: it
// is in every link to a note. That a row is there and hidden is told only to who
// names a clock of it as well, which nobody has who was never sent it; to anyone
// else it is as one that never was.
func (s *Service) Held(ctx context.Context, userID, notebookID, epoch string, seq int64, held []HeldRow) (*Held, error) {
	if len(held) > MaxHeld {
		return nil, apperr.New(apperr.Invalid, "Ask about %d rows at a time.", MaxHeld)
	}
	out := &Held{Notebook: HeldUnknown, Closed: []string{}}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if apperr.KindOf(err) == apperr.NotFound {
		v, err = nil, nil
	}
	if err != nil {
		return nil, err
	}
	restores, err := s.st.Restores(ctx)
	if err != nil {
		return nil, err
	}
	restores = restoresSince(restores, epoch)
	for _, r := range restores {
		if out.Since == nil || r.From.Before(*out.Since) {
			out.Since = &r.From
		}
	}
	if out.Since != nil && out.Since.IsZero() {
		out.Since = nil
	}
	if v != nil {
		out.Notebook, out.Members = HeldOpen, v.inNotebook()
		out.Behind = behind(restores, notebookID, seq)
	} else {
		out.Behind = isOlder(restores, notebookID)
	}

	d := s.st.DB()
	asked := map[string]map[string][]string{}
	for _, h := range held {
		e := entities[h.Entity]
		if e == nil || asked[h.Entity][h.ID] != nil {
			continue
		}
		if asked[h.Entity] == nil {
			asked[h.Entity] = map[string][]string{}
		}
		// No row has more clocks than fields: naming many is guessing.
		asked[h.Entity][h.ID] = append([]string{}, h.Clocks[:min(len(h.Clocks), len(e.fields))]...)
	}
	// Whose notebook each row is in now: a subnotebook may have been in another when
	// the backup was made.
	viewers := map[string]*viewer{notebookID: v}
	for _, name := range syncOrder {
		rows := asked[name]
		if len(rows) == 0 {
			continue
		}
		e := entities[name]
		args := make([]any, 0, len(rows))
		for id := range rows {
			args = append(args, id)
		}
		known, err := queryRows(ctx, d, d.Dialect, e, " WHERE id IN ("+marks(len(args))+")", args...)
		if err != nil {
			return nil, err
		}
		known = slices.DeleteFunc(known, func(r *row) bool {
			if isEmptied(e, r) {
				return true
			}
			for _, clock := range r.clocks {
				if slices.Contains(rows[r.id], clock) {
					return false
				}
			}
			return true
		})
		if len(known) == 0 {
			continue
		}
		scopes, err := scopesOf(ctx, d, d.Dialect, e, known)
		if err != nil {
			return nil, err
		}
		for _, r := range known {
			who, known := viewers[r.notebookID]
			if !known {
				who, err = s.viewer(ctx, s.st, userID, r.notebookID)
				if err != nil && apperr.KindOf(err) != apperr.NotFound {
					return nil, err
				}
				viewers[r.notebookID] = who
			}
			if v == nil && r.notebookID == notebookID {
				return &Held{Notebook: HeldClosed, Since: out.Since, Closed: []string{}}, nil
			}
			if who == nil || !who.sees(scopes[r.id]) {
				out.Closed = append(out.Closed, r.id)
			}
		}
	}
	slices.Sort(out.Closed)
	return out, nil
}

// restoresSince are the restores the database has been through since it had a sync
// epoch, or none when it is not known to have had it.
func restoresSince(all []store.Restored, epoch string) []store.Restored {
	i := slices.IndexFunc(all, func(r store.Restored) bool { return r.Was == epoch })
	if i < 0 || epoch == "" {
		return nil
	}
	return all[i:]
}

// behind is whether each of the backups had a notebook up to a change number.
func behind(restores []store.Restored, notebookID string, seq int64) bool {
	for _, r := range restores {
		if had, ok := r.Seqs[notebookID]; !ok || seq > had {
			return false
		}
	}
	return len(restores) > 0
}

// isOlder is whether a notebook is older than each of the backups, as its ID says.
func isOlder(restores []store.Restored, notebookID string) bool {
	id, err := uuid.Parse(notebookID)
	if err != nil || id.Version() != 7 {
		return false
	}
	made := time.Unix(id.Time().UnixTime())
	return len(restores) > 0 && !slices.ContainsFunc(restores, func(r store.Restored) bool { return !made.Before(r.From) })
}
