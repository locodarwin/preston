package accounts

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

// Reach is what a token or a bot reaches: whole notebooks, with the subnotebooks they get
// later, and places in others. For a token, neither is every notebook of its person, now
// and later; for a bot it is nothing.
type Reach struct {
	Notebooks []string
	Places    []Place
}

// Place is a part of a notebook: a subnotebook by its ID, or one of the places package's.
type Place struct {
	NotebookID, Place string
}

// maxPlaces bounds the places of one token or bot.
const maxPlaces = 500

func (r Reach) all() bool { return len(r.Notebooks) == 0 && len(r.Places) == 0 }

// holds is whether all of another reach is in this one.
func (r Reach) holds(other Reach) bool {
	for _, ws := range other.Notebooks {
		if !slices.Contains(r.Notebooks, ws) {
			return false
		}
	}
	for _, p := range other.Places {
		if !slices.Contains(r.Places, p) && !slices.Contains(r.Notebooks, p.NotebookID) {
			return false
		}
	}
	return true
}

// checkReach checks what a token or a bot is to reach: notebooks its person is in, and
// places they see there. It sorts them, each once, without the places of a whole notebook.
func (s *Service) checkReach(ctx context.Context, q store.Queries, userID string, r Reach) (Reach, error) {
	out := Reach{Notebooks: slices.Compact(slices.Sorted(slices.Values(r.Notebooks)))}
	for _, ws := range out.Notebooks {
		if _, _, err := s.access(ctx, q, userID, ws, authz.ViewNotebook); err != nil {
			return Reach{}, err
		}
	}
	list := slices.Clone(r.Places)
	slices.SortFunc(list, func(a, b Place) int {
		return strings.Compare(a.NotebookID+"\n"+a.Place, b.NotebookID+"\n"+b.Place)
	})
	for _, p := range slices.Compact(list) {
		if slices.Contains(out.Notebooks, p.NotebookID) {
			continue
		}
		switch p.Place {
		case places.Unfiled, places.Shared:
			action := authz.ViewNotebook
			if p.Place == places.Shared {
				action = authz.EditContent
			}
			if _, _, err := s.access(ctx, q, userID, p.NotebookID, action); err != nil {
				return Reach{}, err
			}
		default:
			if _, _, err := s.inSubnotebook(ctx, q, userID, p.NotebookID, p.Place); err != nil {
				return Reach{}, err
			}
		}
		out.Places = append(out.Places, p)
	}
	if len(out.Places) > maxPlaces {
		return Reach{}, fail(Invalid, "That is more than %d places. Choose whole notebooks instead.", maxPlaces)
	}
	return out, nil
}

// setPlaces writes the places a token or a bot reaches.
func setPlaces(ctx context.Context, q store.Queries, tokenID, botID sql.NullString, list []Place) error {
	if err := q.DeleteAgentPlaces(ctx, sqlitedb.DeleteAgentPlacesParams{TokenID: tokenID, BotID: botID}); err != nil {
		return err
	}
	for _, p := range list {
		if err := q.InsertAgentPlace(ctx, sqlitedb.InsertAgentPlaceParams{TokenID: tokenID, BotID: botID, NotebookID: p.NotebookID, Place: p.Place}); err != nil {
			return err
		}
	}
	return nil
}

func listPlaces(ctx context.Context, q store.Queries, tokenID, botID sql.NullString) (Reach, error) {
	rows, err := q.ListAgentPlaces(ctx, sqlitedb.ListAgentPlacesParams{TokenID: tokenID, BotID: botID})
	var out Reach
	for _, r := range rows {
		out.Add(r.NotebookID, r.Place)
	}
	return out, err
}

// Add puts a place as the database has it in a reach.
func (r *Reach) Add(notebookID, place string) {
	if place == places.All {
		r.Notebooks = append(r.Notebooks, notebookID)
	} else {
		r.Places = append(r.Places, Place{notebookID, place})
	}
}

// tokenReach is what a token that is not for every notebook reaches.
func tokenReach(ctx context.Context, q store.Queries, tokenID string) (Reach, error) {
	out, err := listPlaces(ctx, q, sql.NullString{String: tokenID, Valid: true}, sql.NullString{})
	if err != nil {
		return out, err
	}
	out.Notebooks, err = q.ListApiTokenNotebooks(ctx, tokenID)
	return out, err
}

// actsFor is who a token acts as, and what it reaches: nil when they are gone, or a bot of
// theirs is switched off.
func (s *Service) actsFor(ctx context.Context, t sqlitedb.ApiToken) (*Authenticated, error) {
	user, err := s.st.GetUser(ctx, t.UserID)
	if err != nil || user.DeletedAt.Valid {
		return nil, err
	}
	if !user.BotOf.Valid {
		auth := &Authenticated{User: user, Token: &t}
		if !t.AllNotebooks {
			auth.Reach, err = tokenReach(ctx, s.st, t.ID)
		}
		return auth, err
	}
	if user.BotOffAt.Valid {
		return nil, nil
	}
	owner, err := s.st.GetUser(ctx, user.BotOf.String)
	if errors.Is(err, sql.ErrNoRows) || err == nil && owner.DeletedAt.Valid {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	auth := &Authenticated{User: owner, Bot: &user, Token: &t}
	t.AllNotebooks = false
	auth.Reach, err = listPlaces(ctx, s.st, sql.NullString{}, sql.NullString{String: user.ID, Valid: true})
	return auth, err
}
