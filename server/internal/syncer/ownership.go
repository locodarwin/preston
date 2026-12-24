package syncer

// Whose a subnotebook is, whether it is private, which notebook it is in, and what
// becomes of it when its owner goes. Only here are owner_id and private set after
// a subnotebook is made. What is in the Unfiled of someone who goes is in leaving.go.
//
// A subnotebook never belongs to nobody for long. Taking someone out of a notebook
// and settling what was theirs are two steps (SettleSubnotebooks after the first),
// and one that did not get to the second is seen to by the daily purge.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// The kinds of event a subnotebook's own history has (SubnotebookEvents).
const (
	EventHandedOver  = "handed_over"
	EventMadePrivate = "made_private"
	EventMadeShared  = "made_shared"
	EventMoved       = "moved"
)

// HandedOver is a subnotebook that went to someone else.
type HandedOver struct {
	NotebookID, SubnotebookID, Name string
	// From is whose it was, or empty when it was nobody's any more.
	From, To string
	// By is who did it, or empty for the server.
	By string
	// Personal is the personal notebook of whose it was, when a copy went
	// there because they left, or, with To the same as From, the subnotebook
	// itself.
	Personal string
}

// SetHandOverNotice has fn told of each subnotebook that goes to someone else,
// inside the transaction that does it: like a Watcher's, its work exists
// exactly when the change does.
func (s *Service) SetHandOverNotice(fn func(context.Context, store.Queries, HandedOver) error) {
	s.handedOver = fn
}

// inNotebooks is inNotebook for work in more than one, which it holds in one
// order so that no two can wait for each other.
func (s *Service) inNotebooks(ctx context.Context, ids []string, fn func(q store.Queries, tx *sql.Tx) error) error {
	ids = slices.Compact(slices.Sorted(slices.Values(ids)))
	return s.st.InTxConn(ctx, func(q store.Queries, tx *sql.Tx) error {
		if s.st.DB().Dialect == db.Postgres {
			for _, id := range ids {
				if err := q.LockNotebook(ctx, id); err != nil {
					return err
				}
			}
		}
		return fn(q, tx)
	})
}

var errNoSubnotebook = apperr.New(apperr.NotFound, "No such subnotebook.")

// liveSubnotebook is a subnotebook the viewer is in, not in the trash.
func liveSubnotebook(ctx context.Context, tx *sql.Tx, dialect db.Dialect, v *viewer, notebookID, id string) (*row, error) {
	p, err := loadRow(ctx, tx, dialect, entities["subnotebook"], id)
	if err != nil {
		return nil, err
	}
	if !p.exists || p.notebookID != notebookID || p.values["deleted_at"] != nil || !v.in(id).Valid() {
		return nil, errNoSubnotebook
	}
	return p, nil
}

// changingRoles runs a change to who is what in a subnotebook, and resets those
// whose role in it is another afterward.
func changingRoles(ctx context.Context, q store.Queries, notebookID, subnotebookID string, change func() error) ([]string, error) {
	was, err := access.Everyone(ctx, q, notebookID)
	if err != nil {
		return nil, err
	}
	if err := change(); err != nil {
		return nil, err
	}
	before := map[string]authz.SubnotebookRole{}
	for _, p := range was {
		before[p.UserID] = p.In(subnotebookID)
	}
	is, err := access.Everyone(ctx, q, notebookID)
	if err != nil {
		return nil, err
	}
	var reset []string
	for _, p := range is {
		if before[p.UserID] == p.In(subnotebookID) {
			continue
		}
		if err := store.ResetMember(ctx, q, notebookID, p.UserID); err != nil {
			return nil, err
		}
		reset = append(reset, p.UserID)
	}
	return reset, nil
}

// SetPrivate makes a subnotebook private, or opens it to the notebook again. Its
// owner alone may, not the notebook's owners and admins, whatever else they
// may do in it. keep are the members who stay in it, as editors; its guests
// stay as they are. Everyone else's devices let go of it.
func (s *Service) SetPrivate(ctx context.Context, userID, notebookID, subnotebookID string, private bool, keep []string) error {
	d := s.st.DB()
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.NotFound, "No such notebook.")
	}
	if err != nil {
		return err
	}
	var reset []string
	done := false
	err = s.inNotebook(ctx, notebookID, func(q store.Queries, tx *sql.Tx) error {
		reset, done = nil, false
		v, err := s.viewer(ctx, q, userID, notebookID)
		if err != nil {
			return err
		}
		p, err := liveSubnotebook(ctx, tx, d.Dialect, v, notebookID, subnotebookID)
		if err != nil {
			return err
		}
		if p.values["owner_id"] != userID {
			return apperr.New(apperr.Forbidden, "Only the subnotebook's owner can change whether it is private.")
		}
		ws, err := q.GetNotebook(ctx, notebookID)
		if err != nil {
			return err
		}
		if private && ws.IsPersonal {
			return accounts.ErrPersonal()
		}
		if private == p.values["private"] {
			return nil
		}
		now := s.now()
		reset, err = changingRoles(ctx, q, notebookID, subnotebookID, func() error {
			// Those who were in it by name from a time it was private before
			// are not in it now unless they are named again.
			if err := q.DeleteSubnotebookMembers(ctx, subnotebookID); err != nil {
				return err
			}
			if private {
				if err := keepIn(ctx, q, notebookID, subnotebookID, userID, keep, now); err != nil {
					return err
				}
			}
			return s.follow(ctx, q, tx, userID, notebookID, entities["subnotebook"], subnotebookID, serverHLC(now),
				map[string]any{"private": private}, scope(subnotebookID), now)
		})
		if err != nil {
			return err
		}
		done = true
		kind := EventMadeShared
		if private {
			kind = EventMadePrivate
		}
		return subnotebookEvent(ctx, q, userID, notebookID, subnotebookID, kind, map[string]any{}, now)
	})
	if err != nil || !done {
		return err
	}
	s.tellAccessChanged(notebookID, reset)
	return s.changed(ctx, notebookID, since)
}

// keepIn gives members of the notebook a place in a subnotebook being made private.
func keepIn(ctx context.Context, q store.Queries, notebookID, subnotebookID, ownerID string, keep []string, now time.Time) error {
	for _, id := range keep {
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: id})
		if errors.Is(err, sql.ErrNoRows) || err == nil && authz.Role(m.Role) == authz.Guest {
			return fieldError("keep", "Only members of this notebook can be kept in the subnotebook.")
		}
		if err != nil {
			return err
		}
		if id == ownerID {
			continue
		}
		if err := q.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{
			SubnotebookID: subnotebookID, UserID: id, Role: string(authz.Editor), AddedBy: sql.NullString{String: ownerID, Valid: true}, Now: now,
		}); err != nil {
			return err
		}
	}
	return nil
}

// Loser is someone who will no longer see a subnotebook once it is private.
type Loser struct {
	UserID string
	// Worked is whether they have written in it.
	Worked bool
}

// WouldLose lists who sees a subnotebook now and will not once it is private, for
// its owner to pick whom to keep.
func (s *Service) WouldLose(ctx context.Context, userID, notebookID, subnotebookID string) ([]Loser, error) {
	d := s.st.DB()
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	p, err := loadRow(ctx, d, d.Dialect, entities["subnotebook"], subnotebookID)
	if err != nil {
		return nil, err
	}
	if !p.exists || p.notebookID != notebookID || p.values["deleted_at"] != nil || !v.in(subnotebookID).Valid() {
		return nil, errNoSubnotebook
	}
	if p.values["owner_id"] != userID {
		return nil, apperr.New(apperr.Forbidden, "Only the subnotebook's owner can change whether it is private.")
	}
	met, err := access.Meet(ctx, s.st, notebookID, userID)
	if err != nil {
		return nil, err
	}
	if err := met.ReadWork(ctx, s.st, notebookID); err != nil {
		return nil, err
	}
	out := []Loser{}
	if p.values["private"] == true {
		return out, nil
	}
	for id, person := range met.People {
		if id != userID && person.Notebook != authz.Guest {
			out = append(out, Loser{UserID: id, Worked: met.Worked(subnotebookID, id)})
		}
	}
	slices.SortFunc(out, func(a, b Loser) int {
		if a.UserID < b.UserID {
			return -1
		}
		return 1
	})
	return out, nil
}

// HandOver gives a subnotebook to someone else in the notebook, for someone who
// manages its people. Whose it was stays in it as an editor.
func (s *Service) HandOver(ctx context.Context, userID, notebookID, subnotebookID, toID string) error {
	return s.handOver(ctx, notebookID, subnotebookID, toID, userID)
}

// HandOverAsServer is HandOver for whoever runs the server, whose subnotebook it is
// not to see: the way on for one whose owner can no longer be reached.
func (s *Service) HandOverAsServer(ctx context.Context, subnotebookID, toID string) error {
	p, err := s.st.GetSubnotebook(ctx, subnotebookID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && p.DeletedAt.Valid {
		return errNoSubnotebook
	}
	if err != nil {
		return err
	}
	return s.handOver(ctx, p.NotebookID, subnotebookID, toID, "")
}

func (s *Service) handOver(ctx context.Context, notebookID, subnotebookID, toID, by string) error {
	d := s.st.DB()
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.NotFound, "No such notebook.")
	}
	if err != nil {
		return err
	}
	var reset []string
	done := false
	err = s.inNotebook(ctx, notebookID, func(q store.Queries, tx *sql.Tx) error {
		reset, done = nil, false
		v := serverViewer("")
		if by != "" {
			var err error
			if v, err = s.viewer(ctx, q, by, notebookID); err != nil {
				return err
			}
		}
		p, err := liveSubnotebook(ctx, tx, d.Dialect, v, notebookID, subnotebookID)
		if err != nil {
			return err
		}
		if !authz.CanInSubnotebook(v.in(subnotebookID), authz.ManagePeople) {
			return apperr.New(apperr.Forbidden, "Your role in this subnotebook does not allow that.")
		}
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: toID})
		if errors.Is(err, sql.ErrNoRows) || err == nil && authz.Role(m.Role) == authz.Guest {
			return apperr.New(apperr.Invalid, "A subnotebook can only be handed to a member of its notebook.")
		}
		if err != nil {
			return err
		}
		if p.values["owner_id"] == toID {
			return nil
		}
		if owner, _ := p.values["owner_id"].(string); by != "" && isDaily(subnotebookID, notebookID, owner) {
			return apperr.New(apperr.Invalid, "Daily notes are one person's own. Move the notes to a subnotebook and hand that over.")
		}
		done = true
		reset, err = s.give(ctx, q, tx, p, HandedOver{NotebookID: notebookID, To: toID, By: by}, true)
		return err
	})
	if err != nil || !done {
		return err
	}
	s.tellAccessChanged(notebookID, reset)
	return s.changed(ctx, notebookID, since)
}

// give makes a subnotebook someone's, inside the caller's transaction, and returns
// whom it reset for it. Whose it was stays in it as an editor, with stays,
// if they are still in the notebook.
func (s *Service) give(ctx context.Context, q store.Queries, tx *sql.Tx, p *row, h HandedOver, stays bool) ([]string, error) {
	now := s.now()
	h.SubnotebookID = p.id
	h.Name, _ = p.values["name"].(string)
	h.From, _ = p.values["owner_id"].(string)
	notebookID, from, toID, by := h.NotebookID, h.From, h.To, h.By
	reset, err := changingRoles(ctx, q, notebookID, p.id, func() error {
		if stays && from != "" {
			m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: from})
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			// A member is an editor of any subnotebook that is not private as it is.
			if err == nil && (p.values["private"] == true || authz.Role(m.Role) == authz.Guest) {
				if err := q.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{
					SubnotebookID: p.id, UserID: from, Role: string(authz.Editor), AddedBy: sql.NullString{String: by, Valid: by != ""}, Now: now,
				}); err != nil {
					return err
				}
			}
		}
		if _, err := q.DeleteSubnotebookPerson(ctx, sqlitedb.DeleteSubnotebookPersonParams{SubnotebookID: p.id, UserID: toID}); err != nil {
			return err
		}
		return s.follow(ctx, q, tx, by, notebookID, entities["subnotebook"], p.id, serverHLC(now),
			map[string]any{"owner_id": toID}, scope(p.id), now)
	})
	if err != nil {
		return nil, err
	}
	if err := subnotebookEvent(ctx, q, by, notebookID, p.id, EventHandedOver, map[string]any{"from": from, "to": toID}, now); err != nil {
		return nil, err
	}
	if s.handedOver == nil {
		return reset, nil
	}
	return reset, s.handedOver(ctx, q, h)
}

// subnotebookEvent puts an event in a subnotebook's own history. An actor of "" is the
// server.
func subnotebookEvent(ctx context.Context, q store.Queries, actor, notebookID, subnotebookID, kind string, data map[string]any, now time.Time) error {
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	return q.InsertActivity(ctx, sqlitedb.InsertActivityParams{
		ID: uuid.Must(uuid.NewV7()).String(), NotebookID: notebookID, SubnotebookID: subnotebookID, ActorID: actor,
		Kind: kind, Data: string(raw), Now: now,
	})
}

// PrivateUse is how many private subnotebooks a notebook holds and the bytes in
// them, for its owners and admins, who are told no more than that about the
// ones they are not in.
func (s *Service) PrivateUse(ctx context.Context, userID, notebookID string) (subnotebooks, bytes int64, err error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return 0, 0, err
	}
	if !authz.Can(v.role, authz.SeePrivateUse) {
		return 0, 0, apperr.New(apperr.Forbidden, "Your role in this notebook does not allow that.")
	}
	use, err := s.st.PrivateUse(ctx, notebookID)
	return use.Subnotebooks, use.Bytes, err
}

// SettleSubnotebooks finds a home for the subnotebooks of a notebook whose owner is no
// longer in it, or no longer more than a guest there. One that is not private
// goes to the notebook's first owner. A private one goes to the editor who is a
// member there and has been in it the longest, and its owner takes a copy along
// to their personal notebook; if there is no such editor, it goes to that notebook
// itself. The private subnotebook of a deleted account that nobody takes over is deleted.
func (s *Service) SettleSubnotebooks(ctx context.Context, notebookID string) error {
	ids, err := s.st.ListSubnotebooksAdrift(ctx, notebookID)
	if err != nil || len(ids) == 0 {
		return err
	}
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.settle(ctx, notebookID, id, false); err != nil {
			return err
		}
	}
	return s.changed(ctx, notebookID, since)
}

// SettleAll is SettleSubnotebooks for every notebook, and SettleUnfiled for everyone
// who left one, for what was left over.
func (s *Service) SettleAll(ctx context.Context) error {
	notebooks, err := s.st.ListNotebooksAdrift(ctx)
	if err != nil {
		return err
	}
	for _, id := range notebooks {
		if err := s.SettleSubnotebooks(ctx, id); err != nil {
			return err
		}
	}
	left, err := s.st.ListUnfiledAdrift(ctx)
	if err != nil {
		return err
	}
	for _, l := range left {
		if err := s.SettleUnfiled(ctx, l.NotebookID, l.UserID); err != nil {
			return err
		}
	}
	return nil
}

// ReturnPrivateSubnotebooks sends each private subnotebook in a notebook to its owner's
// personal notebook, but those of who is deleting the notebook, before it goes.
func (s *Service) ReturnPrivateSubnotebooks(ctx context.Context, notebookID, deletedBy string) error {
	subnotebooks, err := s.st.ListPrivateSubnotebooks(ctx, notebookID)
	if err != nil {
		return err
	}
	for _, p := range subnotebooks {
		if p.OwnerID.String == deletedBy {
			continue
		}
		if err := s.settle(ctx, notebookID, p.ID, true); err != nil {
			return err
		}
	}
	return nil
}

// settle finds a home for one subnotebook (SettleSubnotebooks), or with returning sends
// a private one to its owner's personal notebook whether or not they are still
// in this one.
func (s *Service) settle(ctx context.Context, notebookID, subnotebookID string, returning bool) error {
	d := s.st.DB()
	p, err := s.st.GetSubnotebook(ctx, subnotebookID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	owner, personal := p.OwnerID.String, ""
	if owner != "" {
		personal, err = s.st.PersonalNotebookOf(ctx, owner)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	held := []string{notebookID}
	if personal != "" {
		held = append(held, personal)
	}
	var reset []string
	moved := false
	err = s.inNotebooks(ctx, held, func(q store.Queries, tx *sql.Tx) error {
		reset, moved = nil, false
		r, err := loadLeft(ctx, tx, d.Dialect, entities["subnotebook"], subnotebookID)
		if err != nil || !r.exists || r.notebookID != notebookID || r.values["owner_id"] != p.OwnerID.String && p.OwnerID.Valid {
			return err // settled meanwhile
		}
		if !returning {
			m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: owner})
			if err == nil && (r.values["private"] == true || authz.Role(m.Role) != authz.Guest) {
				return nil // back in the notebook
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		if isEmptied(entities["subnotebook"], r) {
			reset, err = s.settleEmptied(ctx, q, tx, r, returning)
			return err
		}
		if r.values["private"] != true {
			to, err := q.FirstOwner(ctx, notebookID)
			if err != nil {
				return err
			}
			reset, err = s.give(ctx, q, tx, r, HandedOver{NotebookID: notebookID, To: to}, false)
			return err
		}
		to, err := q.NextOwner(ctx, subnotebookID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		switch {
		case to != "" && !returning:
			if personal != "" && r.values["deleted_at"] == nil {
				if err := s.copySubnotebook(ctx, q, tx, notebookID, r, personal, owner); err != nil {
					return err
				}
				moved = true
			}
			h := HandedOver{NotebookID: notebookID, To: to}
			if moved {
				h.Personal = personal
			}
			reset, err = s.give(ctx, q, tx, r, h, false)
			return err
		case personal != "":
			moved = true
			if reset, err = s.takeTo(ctx, q, tx, notebookID, r, personal, owner, false); err != nil {
				return err
			}
			if err = store.ResetMember(ctx, q, personal, owner); err != nil || s.handedOver == nil {
				return err
			}
			name, _ := r.values["name"].(string)
			return s.handedOver(ctx, q, HandedOver{NotebookID: notebookID, SubnotebookID: subnotebookID, Name: name, From: owner, To: owner, Personal: personal})
		case returning:
			return nil // nobody's any more: it goes with the notebook
		}
		reset, err = s.dropSubnotebook(ctx, q, tx, notebookID, subnotebookID)
		return err
	})
	if err != nil {
		return err
	}
	s.tellAccessChanged(notebookID, reset)
	if moved {
		s.tellAccessChanged(personal, []string{owner})
	}
	return nil
}

// settleEmptied is settle for a subnotebook that a purge emptied and left for a picture's
// sake. Nobody hears of it, and it goes to nobody's personal notebook, where nothing
// shows the picture: it is someone else's here, or goes. It returns whom it reset.
func (s *Service) settleEmptied(ctx context.Context, q store.Queries, tx *sql.Tx, r *row, returning bool) ([]string, error) {
	if returning {
		return nil, nil // it goes with the notebook
	}
	next := func() (string, error) { return q.FirstOwner(ctx, r.notebookID) }
	if r.values["private"] == true {
		next = func() (string, error) { return q.NextOwner(ctx, r.id) }
	}
	to, err := next()
	if errors.Is(err, sql.ErrNoRows) {
		return s.dropSubnotebook(ctx, q, tx, r.notebookID, r.id)
	}
	if err != nil {
		return nil, err
	}
	_, err = tx.ExecContext(ctx, rebind(s.st.DB().Dialect, "UPDATE subnotebooks SET owner_id = ? WHERE id = ?"), to, r.id)
	return nil, err
}

// leaveNotebook resets everyone in a subnotebook as it leaves a notebook, and takes
// it out of the change log, whose reader could no longer tell that it was
// private.
func leaveNotebook(ctx context.Context, q store.Queries, notebookID, subnotebookID string) ([]string, error) {
	people, err := everyViewer(ctx, q, notebookID)
	if err != nil {
		return nil, err
	}
	var reset []string
	for _, v := range people {
		if !v.in(subnotebookID).Valid() {
			continue
		}
		if err := store.ResetMember(ctx, q, notebookID, v.userID); err != nil {
			return nil, err
		}
		reset = append(reset, v.userID)
	}
	return reset, q.DeleteScopeChanges(ctx, sqlitedb.DeleteScopeChangesParams{NotebookID: notebookID, Scope: scope(subnotebookID).null()})
}

// dropSubnotebook deletes a subnotebook for good.
func (s *Service) dropSubnotebook(ctx context.Context, q store.Queries, tx *sql.Tx, notebookID, subnotebookID string) ([]string, error) {
	d := s.st.DB()
	if err := s.letGoOf(ctx, q, tx, notebookID, subnotebookID); err != nil {
		return nil, err
	}
	reset, err := leaveNotebook(ctx, q, notebookID, subnotebookID)
	if err != nil {
		return nil, err
	}
	// Other people's daily notes that were moved into it.
	days, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM notes WHERE subnotebook_id = ? AND day IS NOT NULL"), subnotebookID)
	if err != nil {
		return nil, err
	}
	for _, id := range days {
		if err := s.rememberDay(ctx, tx, notebookID, id, s.now()); err != nil {
			return nil, err
		}
	}
	_, err = tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM subnotebooks WHERE id = ?"), subnotebookID)
	return reset, err
}

// letGoOf ends what rows that stay in a notebook say of a subnotebook that leaves
// it, the links from notes elsewhere to its files, and tells the devices that
// hold them.
func (s *Service) letGoOf(ctx context.Context, q store.Queries, tx *sql.Tx, notebookID, subnotebookID string) error {
	return s.dropFileLinks(ctx, q, tx, notebookID, ` WHERE file_id IN (SELECT id FROM files WHERE subnotebook_id = ?)
		AND note_id NOT IN (SELECT id FROM notes WHERE subnotebook_id = ?) ORDER BY id`, subnotebookID, subnotebookID)
}

// dropFileLinks deletes links from notes to files for good, having told the
// devices that hold them that they are deleted.
func (s *Service) dropFileLinks(ctx context.Context, q store.Queries, tx *sql.Tx, notebookID, where string, args ...any) error {
	d := s.st.DB()
	now := s.now()
	e := entities["note_file"]
	links, err := queryRows(ctx, tx, d.Dialect, e, where, args...)
	if err != nil || len(links) == 0 {
		return err
	}
	scopes, err := scopesOf(ctx, tx, d.Dialect, e, links)
	if err != nil {
		return err
	}
	for _, r := range links {
		if r.values["deleted_at"] == nil {
			if err := s.follow(ctx, q, tx, "", notebookID, e, r.id, serverHLC(now), map[string]any{"deleted_at": now}, scopes[r.id], now); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM note_files WHERE id = ?"), r.id); err != nil {
			return err
		}
	}
	return nil
}

// SubnotebookMove asks for a subnotebook to go to another notebook (MoveSubnotebook).
type SubnotebookMove struct {
	NotebookID string
	// Private is whether it is private there; nil leaves it as it is.
	Private *bool
}

// MoveSubnotebook takes a subnotebook to another notebook its owner is a member of, with
// everything in it and its history. Who sees it is decided there from then on:
// the people named in it and its open invitations stay behind.
func (s *Service) MoveSubnotebook(ctx context.Context, userID, notebookID, subnotebookID string, m SubnotebookMove) error {
	d := s.st.DB()
	if _, err := s.viewer(ctx, s.st, userID, notebookID); err != nil {
		return err
	}
	if m.NotebookID == notebookID {
		return fieldError("notebookId", "It is in that notebook already.")
	}
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	var left, came []string
	err = s.inNotebooks(ctx, []string{notebookID, m.NotebookID}, func(q store.Queries, tx *sql.Tx) error {
		left, came = nil, nil
		v, err := s.viewer(ctx, q, userID, notebookID)
		if err != nil {
			return err
		}
		p, err := loadRow(ctx, tx, d.Dialect, entities["subnotebook"], subnotebookID)
		if err != nil {
			return err
		}
		if !p.exists || p.notebookID != notebookID || !v.in(subnotebookID).Valid() {
			return errNoSubnotebook
		}
		if !authz.CanInSubnotebook(v.in(subnotebookID), authz.MoveSubnotebook) {
			return apperr.New(apperr.Forbidden, "Your role in this subnotebook does not allow that.")
		}
		there, err := s.viewer(ctx, q, userID, m.NotebookID)
		if err != nil {
			return err
		}
		if !there.inNotebook() {
			return apperr.New(apperr.Forbidden, "You are a guest in that notebook. Only its members can bring a subnotebook there.")
		}
		if p.values["deleted_at"] != nil {
			return apperr.New(apperr.Conflict, "This subnotebook is in the trash. Bring it back before moving it.")
		}
		private := p.values["private"] == true
		if m.Private != nil {
			private = *m.Private
		}
		target, err := q.GetNotebook(ctx, m.NotebookID)
		if err != nil {
			return err
		}
		private = private && !target.IsPersonal
		owner, _ := p.values["owner_id"].(string)
		o, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: m.NotebookID, UserID: owner})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err != nil || authz.Role(o.Role) == authz.Guest {
			owner = userID
		}
		if left, err = s.takeTo(ctx, q, tx, notebookID, p, m.NotebookID, owner, private); err != nil {
			return err
		}
		if err := subnotebookEvent(ctx, q, userID, m.NotebookID, subnotebookID, EventMoved, map[string]any{}, s.now()); err != nil {
			return err
		}
		people, err := everyViewer(ctx, q, m.NotebookID)
		if err != nil {
			return err
		}
		for _, v := range people {
			if !v.in(subnotebookID).Valid() {
				continue
			}
			if err := store.ResetMember(ctx, q, m.NotebookID, v.userID); err != nil {
				return err
			}
			came = append(came, v.userID)
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.tellAccessChanged(notebookID, left)
	s.tellAccessChanged(m.NotebookID, came)
	return s.changed(ctx, notebookID, since)
}

// noteTables are the tables of what is on a note, its versions and links among
// them.
var noteTables = func() []string {
	out := []string{"note_versions", "note_links"}
	for _, e := range onNote {
		out = append(out, e.table)
	}
	return out
}()

// takeTo takes a subnotebook, with all that is in it and its history, to another
// notebook, where it is ownerID's. It returns those it reset in the notebook it
// left; the caller sees to those who see it now.
func (s *Service) takeTo(ctx context.Context, q store.Queries, tx *sql.Tx, from string, p *row, to, ownerID string, private bool) ([]string, error) {
	d := s.st.DB()
	if err := s.letGoOf(ctx, q, tx, from, p.id); err != nil {
		return nil, err
	}
	reset, err := leaveNotebook(ctx, q, from, p.id)
	if err != nil {
		return nil, err
	}
	const (
		notes = "(SELECT id FROM notes WHERE subnotebook_id = ?)"
		files = "(SELECT id FROM files WHERE subnotebook_id = ?)"
	)
	exec := func(query string, args ...any) error {
		_, err := tx.ExecContext(ctx, rebind(d.Dialect, query), args...)
		return err
	}
	// What it names of the notebook it leaves.
	for _, query := range []string{
		"DELETE FROM subnotebook_people WHERE subnotebook_id = ?",
		"DELETE FROM invites WHERE subnotebook_id = ?",
		"DELETE FROM notifications WHERE note_thread_id IN (SELECT id FROM note_threads WHERE note_id IN " + notes + ") OR file_id IN " + files,
		"DELETE FROM note_files WHERE note_id IN " + notes + " AND file_id NOT IN " + files,
		"UPDATE notes SET template_id = NULL WHERE subnotebook_id = ?",
		"UPDATE files SET checked_out_by = NULL, checked_out_at = NULL WHERE subnotebook_id = ?",
	} {
		if err := exec(query, slices.Repeat([]any{p.id}, strings.Count(query, "?"))...); err != nil {
			return nil, err
		}
	}
	if err := exec("UPDATE subnotebooks SET notebook_id = ?, private = ?, owner_id = ? WHERE id = ?", to, private, ownerID, p.id); err != nil {
		return nil, err
	}
	moves := []struct{ table, of string }{
		{"notes", "subnotebook_id = ?"}, {"folders", "subnotebook_id = ?"}, {"files", "subnotebook_id = ?"},
		{"dictionary_words", "subnotebook_id = ?"}, {"activity", "subnotebook_id = ?"}, {"file_versions", "file_id IN " + files},
	}
	for _, table := range noteTables {
		moves = append(moves, struct{ table, of string }{table, "note_id IN " + notes})
	}
	for _, t := range moves {
		if err := exec("UPDATE "+t.table+" SET notebook_id = ? WHERE "+t.of, to, p.id); err != nil {
			return nil, err
		}
	}
	// A word's ID is made from its notebook, among the rest.
	words, err := queryRows(ctx, tx, d.Dialect, entities["dictionary_word"], " WHERE subnotebook_id = ? ORDER BY id", p.id)
	if err != nil {
		return nil, err
	}
	for _, w := range words {
		if err := exec("UPDATE dictionary_words SET id = ? WHERE id = ?", workedIDOf(entities["dictionary_word"], to, w.values), w.id); err != nil {
			return nil, err
		}
	}
	return reset, nil
}
