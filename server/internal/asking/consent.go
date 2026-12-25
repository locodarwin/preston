package asking

import (
	"context"
	"database/sql"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// NotebookState is whether voice notes in a notebook someone is in may be sent.
type NotebookState struct {
	ID string
	On bool
	// Mine is whether they may turn it on and off.
	Mine bool
}

// State is what someone can do with their notes here.
type State struct {
	// Speech is whether voice notes are turned into text.
	Speech bool
	// To is where what is sent goes.
	To string
	// Own is whether what only they see may be sent too: their Unfiled, and the private
	// subnotebooks they own.
	Own       bool
	Notebooks []NotebookState
}

// State is what there is for someone.
func (s *Service) State(ctx context.Context, userID string) (State, error) {
	out := State{Notebooks: []NotebookState{}}
	p, err := s.place(ctx)
	if err != nil {
		return out, err
	}
	out.Speech, out.To = p.Set(), p.Host()
	if out.To == "" {
		return out, nil
	}
	given, err := s.st.ListAskingConsents(ctx, sql.NullString{String: userID, Valid: true})
	if err != nil {
		return out, err
	}
	on := map[string]bool{}
	for _, c := range given {
		on[c.ID] = c.Address == out.To
	}
	out.Own = on[userID]
	in, err := s.st.ListUserMemberships(ctx, userID)
	if err != nil {
		return out, err
	}
	for _, m := range in {
		if !m.DeletedAt.Valid {
			out.Notebooks = append(out.Notebooks, NotebookState{ID: m.ID, On: on[m.ID], Mine: authz.Can(authz.Role(m.Role), authz.SendVoice)})
		}
	}
	return out, nil
}

// Turn turns it on or off for a notebook, which only its owners may, or with no notebook for
// what only this person sees. to is where they were told it goes.
func (s *Service) Turn(ctx context.Context, userID, notebookID string, on bool, to string) error {
	p, err := s.place(ctx)
	if err != nil {
		return err
	}
	if on && p.Host() == "" {
		return errOff
	}
	if on && to != p.Host() {
		return apperr.New(apperr.Conflict, "The speech server is somewhere else now. Look again at where your voice notes would go.")
	}
	id := sqlitedb.GiveAskingConsentParams{ID: userID, UserID: sql.NullString{String: userID, Valid: true}, Address: to, GivenBy: userID, Now: store.Now()}
	if notebookID != "" {
		id.ID, id.UserID, id.NotebookID = notebookID, sql.NullString{}, sql.NullString{String: notebookID, Valid: true}
		role, err := s.sync.RoleIn(ctx, userID, notebookID)
		if err != nil {
			return err
		}
		if !authz.Can(role, authz.SendVoice) {
			return apperr.New(apperr.Forbidden, "Only an owner of this notebook can let its voice notes be sent.")
		}
	}
	if on {
		err = s.st.GiveAskingConsent(ctx, id)
	} else {
		err = s.st.TakeAskingConsent(ctx, id.ID)
	}
	return err
}

var errOff = apperr.New(apperr.Unavailable, "This Preston has no server that turns speech into text.")
