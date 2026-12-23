package syncer

// Whose a project is, whether it is private, which library it is in, and what
// becomes of it when its owner goes. Only here are owner_id and private set after
// a project is made. What is in the Unfiled of someone who goes is in leaving.go.
//
// A project never belongs to nobody for long. Taking someone out of a library
// and settling what was theirs are two steps (SettleProjects after the first),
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

// The kinds of event a project's own history has (ProjectEvents).
const (
	EventHandedOver  = "handed_over"
	EventMadePrivate = "made_private"
	EventMadeShared  = "made_shared"
	EventMoved       = "moved"
)

// HandedOver is a project that went to someone else.
type HandedOver struct {
	LibraryID, ProjectID, Name string
	// From is whose it was, or empty when it was nobody's any more.
	From, To string
	// By is who did it, or empty for the server.
	By string
	// Personal is the personal library of whose it was, when a copy went
	// there because they left, or, with To the same as From, the project
	// itself.
	Personal string
}

// SetHandOverNotice has fn told of each project that goes to someone else,
// inside the transaction that does it: like a Watcher's, its work exists
// exactly when the change does.
func (s *Service) SetHandOverNotice(fn func(context.Context, store.Queries, HandedOver) error) {
	s.handedOver = fn
}

// inLibraries is inLibrary for work in more than one, which it holds in one
// order so that no two can wait for each other.
func (s *Service) inLibraries(ctx context.Context, ids []string, fn func(q store.Queries, tx *sql.Tx) error) error {
	ids = slices.Compact(slices.Sorted(slices.Values(ids)))
	return s.st.InTxConn(ctx, func(q store.Queries, tx *sql.Tx) error {
		if s.st.DB().Dialect == db.Postgres {
			for _, id := range ids {
				if err := q.LockLibrary(ctx, id); err != nil {
					return err
				}
			}
		}
		return fn(q, tx)
	})
}

var errNoProject = apperr.New(apperr.NotFound, "No such project.")

// liveProject is a project the viewer is in, not in the trash.
func liveProject(ctx context.Context, tx *sql.Tx, dialect db.Dialect, v *viewer, libraryID, id string) (*row, error) {
	p, err := loadRow(ctx, tx, dialect, entities["project"], id)
	if err != nil {
		return nil, err
	}
	if !p.exists || p.libraryID != libraryID || p.values["deleted_at"] != nil || !v.in(id).Valid() {
		return nil, errNoProject
	}
	return p, nil
}

// changingRoles runs a change to who is what in a project, and resets those
// whose role in it is another afterward.
func changingRoles(ctx context.Context, q store.Queries, libraryID, projectID string, change func() error) ([]string, error) {
	was, err := access.Everyone(ctx, q, libraryID)
	if err != nil {
		return nil, err
	}
	if err := change(); err != nil {
		return nil, err
	}
	before := map[string]authz.ProjectRole{}
	for _, p := range was {
		before[p.UserID] = p.In(projectID)
	}
	is, err := access.Everyone(ctx, q, libraryID)
	if err != nil {
		return nil, err
	}
	var reset []string
	for _, p := range is {
		if before[p.UserID] == p.In(projectID) {
			continue
		}
		if err := store.ResetMember(ctx, q, libraryID, p.UserID); err != nil {
			return nil, err
		}
		reset = append(reset, p.UserID)
	}
	return reset, nil
}

// SetPrivate makes a project private, or opens it to the library again. Its
// owner alone may, not the library's owners and admins, whatever else they
// may do in it. keep are the members who stay in it, as editors; its guests
// stay as they are. Everyone else's devices let go of it.
func (s *Service) SetPrivate(ctx context.Context, userID, libraryID, projectID string, private bool, keep []string) error {
	d := s.st.DB()
	since, err := s.st.GetChangeSeq(ctx, libraryID)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.NotFound, "No such library.")
	}
	if err != nil {
		return err
	}
	var reset []string
	done := false
	err = s.inLibrary(ctx, libraryID, func(q store.Queries, tx *sql.Tx) error {
		reset, done = nil, false
		v, err := s.viewer(ctx, q, userID, libraryID)
		if err != nil {
			return err
		}
		p, err := liveProject(ctx, tx, d.Dialect, v, libraryID, projectID)
		if err != nil {
			return err
		}
		if p.values["owner_id"] != userID {
			return apperr.New(apperr.Forbidden, "Only the subnotebook's owner can change whether it is private.")
		}
		ws, err := q.GetLibrary(ctx, libraryID)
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
		reset, err = changingRoles(ctx, q, libraryID, projectID, func() error {
			// Those who were in it by name from a time it was private before
			// are not in it now unless they are named again.
			if err := q.DeleteProjectMembers(ctx, projectID); err != nil {
				return err
			}
			if private {
				if err := keepIn(ctx, q, libraryID, projectID, userID, keep, now); err != nil {
					return err
				}
			}
			return s.follow(ctx, q, tx, userID, libraryID, entities["project"], projectID, serverHLC(now),
				map[string]any{"private": private}, scope(projectID), now)
		})
		if err != nil {
			return err
		}
		done = true
		kind := EventMadeShared
		if private {
			kind = EventMadePrivate
		}
		return projectEvent(ctx, q, userID, libraryID, projectID, kind, map[string]any{}, now)
	})
	if err != nil || !done {
		return err
	}
	s.tellAccessChanged(libraryID, reset)
	return s.changed(ctx, libraryID, since)
}

// keepIn gives members of the library a place in a project being made private.
func keepIn(ctx context.Context, q store.Queries, libraryID, projectID, ownerID string, keep []string, now time.Time) error {
	for _, id := range keep {
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: id})
		if errors.Is(err, sql.ErrNoRows) || err == nil && authz.Role(m.Role) == authz.Guest {
			return fieldError("keep", "Only members of this notebook can be kept in the subnotebook.")
		}
		if err != nil {
			return err
		}
		if id == ownerID {
			continue
		}
		if err := q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{
			ProjectID: projectID, UserID: id, Role: string(authz.Editor), AddedBy: sql.NullString{String: ownerID, Valid: true}, Now: now,
		}); err != nil {
			return err
		}
	}
	return nil
}

// Loser is someone who will no longer see a project once it is private.
type Loser struct {
	UserID string
	// Worked is whether they have written in it.
	Worked bool
}

// WouldLose lists who sees a project now and will not once it is private, for
// its owner to pick whom to keep.
func (s *Service) WouldLose(ctx context.Context, userID, libraryID, projectID string) ([]Loser, error) {
	d := s.st.DB()
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	p, err := loadRow(ctx, d, d.Dialect, entities["project"], projectID)
	if err != nil {
		return nil, err
	}
	if !p.exists || p.libraryID != libraryID || p.values["deleted_at"] != nil || !v.in(projectID).Valid() {
		return nil, errNoProject
	}
	if p.values["owner_id"] != userID {
		return nil, apperr.New(apperr.Forbidden, "Only the subnotebook's owner can change whether it is private.")
	}
	met, err := access.Meet(ctx, s.st, libraryID, userID)
	if err != nil {
		return nil, err
	}
	if err := met.ReadWork(ctx, s.st, libraryID); err != nil {
		return nil, err
	}
	out := []Loser{}
	if p.values["private"] == true {
		return out, nil
	}
	for id, person := range met.People {
		if id != userID && person.Library != authz.Guest {
			out = append(out, Loser{UserID: id, Worked: met.Worked(projectID, id)})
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

// HandOver gives a project to someone else in the library, for someone who
// manages its people. Whose it was stays in it as an editor.
func (s *Service) HandOver(ctx context.Context, userID, libraryID, projectID, toID string) error {
	return s.handOver(ctx, libraryID, projectID, toID, userID)
}

// HandOverAsServer is HandOver for whoever runs the server, whose project it is
// not to see: the way on for one whose owner can no longer be reached.
func (s *Service) HandOverAsServer(ctx context.Context, projectID, toID string) error {
	p, err := s.st.GetProject(ctx, projectID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && p.DeletedAt.Valid {
		return errNoProject
	}
	if err != nil {
		return err
	}
	return s.handOver(ctx, p.LibraryID, projectID, toID, "")
}

func (s *Service) handOver(ctx context.Context, libraryID, projectID, toID, by string) error {
	d := s.st.DB()
	since, err := s.st.GetChangeSeq(ctx, libraryID)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.NotFound, "No such library.")
	}
	if err != nil {
		return err
	}
	var reset []string
	done := false
	err = s.inLibrary(ctx, libraryID, func(q store.Queries, tx *sql.Tx) error {
		reset, done = nil, false
		v := serverViewer("")
		if by != "" {
			var err error
			if v, err = s.viewer(ctx, q, by, libraryID); err != nil {
				return err
			}
		}
		p, err := liveProject(ctx, tx, d.Dialect, v, libraryID, projectID)
		if err != nil {
			return err
		}
		if !authz.CanInProject(v.in(projectID), authz.ManagePeople) {
			return apperr.New(apperr.Forbidden, "Your role in this subnotebook does not allow that.")
		}
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: toID})
		if errors.Is(err, sql.ErrNoRows) || err == nil && authz.Role(m.Role) == authz.Guest {
			return apperr.New(apperr.Invalid, "A subnotebook can only be handed to a member of its notebook.")
		}
		if err != nil {
			return err
		}
		if p.values["owner_id"] == toID {
			return nil
		}
		done = true
		reset, err = s.give(ctx, q, tx, p, HandedOver{LibraryID: libraryID, To: toID, By: by}, true)
		return err
	})
	if err != nil || !done {
		return err
	}
	s.tellAccessChanged(libraryID, reset)
	return s.changed(ctx, libraryID, since)
}

// give makes a project someone's, inside the caller's transaction, and returns
// whom it reset for it. Whose it was stays in it as an editor, with stays,
// if they are still in the library.
func (s *Service) give(ctx context.Context, q store.Queries, tx *sql.Tx, p *row, h HandedOver, stays bool) ([]string, error) {
	now := s.now()
	h.ProjectID = p.id
	h.Name, _ = p.values["name"].(string)
	h.From, _ = p.values["owner_id"].(string)
	libraryID, from, toID, by := h.LibraryID, h.From, h.To, h.By
	reset, err := changingRoles(ctx, q, libraryID, p.id, func() error {
		if stays && from != "" {
			m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: from})
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			// A member is an editor of any project that is not private as it is.
			if err == nil && (p.values["private"] == true || authz.Role(m.Role) == authz.Guest) {
				if err := q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{
					ProjectID: p.id, UserID: from, Role: string(authz.Editor), AddedBy: sql.NullString{String: by, Valid: by != ""}, Now: now,
				}); err != nil {
					return err
				}
			}
		}
		if _, err := q.DeleteProjectPerson(ctx, sqlitedb.DeleteProjectPersonParams{ProjectID: p.id, UserID: toID}); err != nil {
			return err
		}
		return s.follow(ctx, q, tx, by, libraryID, entities["project"], p.id, serverHLC(now),
			map[string]any{"owner_id": toID}, scope(p.id), now)
	})
	if err != nil {
		return nil, err
	}
	if err := projectEvent(ctx, q, by, libraryID, p.id, EventHandedOver, map[string]any{"from": from, "to": toID}, now); err != nil {
		return nil, err
	}
	if s.handedOver == nil {
		return reset, nil
	}
	return reset, s.handedOver(ctx, q, h)
}

// projectEvent puts an event in a project's own history. An actor of "" is the
// server.
func projectEvent(ctx context.Context, q store.Queries, actor, libraryID, projectID, kind string, data map[string]any, now time.Time) error {
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	return q.InsertActivity(ctx, sqlitedb.InsertActivityParams{
		ID: uuid.Must(uuid.NewV7()).String(), LibraryID: libraryID, ProjectID: projectID, ActorID: actor,
		Kind: kind, Data: string(raw), Now: now,
	})
}

// PrivateUse is how many private projects a library holds and the bytes in
// them, for its owners and admins, who are told no more than that about the
// ones they are not in.
func (s *Service) PrivateUse(ctx context.Context, userID, libraryID string) (projects, bytes int64, err error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return 0, 0, err
	}
	if !authz.Can(v.role, authz.SeePrivateUse) {
		return 0, 0, apperr.New(apperr.Forbidden, "Your role in this library does not allow that.")
	}
	use, err := s.st.PrivateUse(ctx, libraryID)
	return use.Projects, use.Bytes, err
}

// SettleProjects finds a home for the projects of a library whose owner is no
// longer in it, or no longer more than a guest there. One that is not private
// goes to the library's first owner. A private one goes to the editor who is a
// member there and has been in it the longest, and its owner takes a copy along
// to their personal library; if there is no such editor, it goes to that library
// itself. The private project of a deleted account that nobody takes over is deleted.
func (s *Service) SettleProjects(ctx context.Context, libraryID string) error {
	ids, err := s.st.ListProjectsAdrift(ctx, libraryID)
	if err != nil || len(ids) == 0 {
		return err
	}
	since, err := s.st.GetChangeSeq(ctx, libraryID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.settle(ctx, libraryID, id, false); err != nil {
			return err
		}
	}
	return s.changed(ctx, libraryID, since)
}

// SettleAll is SettleProjects for every library, and SettleUnfiled for everyone
// who left one, for what was left over.
func (s *Service) SettleAll(ctx context.Context) error {
	libraries, err := s.st.ListLibrariesAdrift(ctx)
	if err != nil {
		return err
	}
	for _, id := range libraries {
		if err := s.SettleProjects(ctx, id); err != nil {
			return err
		}
	}
	left, err := s.st.ListUnfiledAdrift(ctx)
	if err != nil {
		return err
	}
	for _, l := range left {
		if err := s.SettleUnfiled(ctx, l.LibraryID, l.UserID); err != nil {
			return err
		}
	}
	return nil
}

// ReturnPrivateProjects sends each private project in a library to its owner's
// personal library, but those of who is deleting the library, before it goes.
func (s *Service) ReturnPrivateProjects(ctx context.Context, libraryID, deletedBy string) error {
	projects, err := s.st.ListPrivateProjects(ctx, libraryID)
	if err != nil {
		return err
	}
	for _, p := range projects {
		if p.OwnerID.String == deletedBy {
			continue
		}
		if err := s.settle(ctx, libraryID, p.ID, true); err != nil {
			return err
		}
	}
	return nil
}

// settle finds a home for one project (SettleProjects), or with returning sends
// a private one to its owner's personal library whether or not they are still
// in this one.
func (s *Service) settle(ctx context.Context, libraryID, projectID string, returning bool) error {
	d := s.st.DB()
	p, err := s.st.GetProject(ctx, projectID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	owner, personal := p.OwnerID.String, ""
	if owner != "" {
		personal, err = s.st.PersonalLibraryOf(ctx, owner)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	held := []string{libraryID}
	if personal != "" {
		held = append(held, personal)
	}
	var reset []string
	moved := false
	err = s.inLibraries(ctx, held, func(q store.Queries, tx *sql.Tx) error {
		reset, moved = nil, false
		r, err := loadRow(ctx, tx, d.Dialect, entities["project"], projectID)
		if err != nil || !r.exists || r.libraryID != libraryID || r.values["owner_id"] != p.OwnerID.String && p.OwnerID.Valid {
			return err // settled meanwhile
		}
		if !returning {
			m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: owner})
			if err == nil && (r.values["private"] == true || authz.Role(m.Role) != authz.Guest) {
				return nil // back in the library
			}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		if r.values["private"] != true {
			to, err := q.FirstOwner(ctx, libraryID)
			if err != nil {
				return err
			}
			reset, err = s.give(ctx, q, tx, r, HandedOver{LibraryID: libraryID, To: to}, false)
			return err
		}
		to, err := q.NextOwner(ctx, projectID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		switch {
		case to != "" && !returning:
			if personal != "" && r.values["deleted_at"] == nil {
				if err := s.copyProject(ctx, q, tx, libraryID, r, personal, owner); err != nil {
					return err
				}
				moved = true
			}
			h := HandedOver{LibraryID: libraryID, To: to}
			if moved {
				h.Personal = personal
			}
			reset, err = s.give(ctx, q, tx, r, h, false)
			return err
		case personal != "":
			moved = true
			if reset, err = s.takeTo(ctx, q, tx, libraryID, r, personal, owner, false); err != nil {
				return err
			}
			if err = store.ResetMember(ctx, q, personal, owner); err != nil || s.handedOver == nil {
				return err
			}
			name, _ := r.values["name"].(string)
			return s.handedOver(ctx, q, HandedOver{LibraryID: libraryID, ProjectID: projectID, Name: name, From: owner, To: owner, Personal: personal})
		case returning:
			return nil // nobody's any more: it goes with the library
		}
		reset, err = s.dropProject(ctx, q, tx, libraryID, projectID)
		return err
	})
	if err != nil {
		return err
	}
	s.tellAccessChanged(libraryID, reset)
	if moved {
		s.tellAccessChanged(personal, []string{owner})
	}
	return nil
}

// leaveLibrary resets everyone in a project as it leaves a library, and takes
// it out of the change log, whose reader could no longer tell that it was
// private.
func leaveLibrary(ctx context.Context, q store.Queries, libraryID, projectID string) ([]string, error) {
	people, err := everyViewer(ctx, q, libraryID)
	if err != nil {
		return nil, err
	}
	var reset []string
	for _, v := range people {
		if !v.in(projectID).Valid() {
			continue
		}
		if err := store.ResetMember(ctx, q, libraryID, v.userID); err != nil {
			return nil, err
		}
		reset = append(reset, v.userID)
	}
	return reset, q.DeleteScopeChanges(ctx, sqlitedb.DeleteScopeChangesParams{LibraryID: libraryID, Scope: scope(projectID).null()})
}

// dropProject deletes a project for good.
func (s *Service) dropProject(ctx context.Context, q store.Queries, tx *sql.Tx, libraryID, projectID string) ([]string, error) {
	d := s.st.DB()
	if err := s.letGoOf(ctx, q, tx, libraryID, projectID); err != nil {
		return nil, err
	}
	reset, err := leaveLibrary(ctx, q, libraryID, projectID)
	if err != nil {
		return nil, err
	}
	_, err = tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM projects WHERE id = ?"), projectID)
	return reset, err
}

// letGoOf ends what rows that stay in a library say of a project that leaves
// it, the links from pages elsewhere to its files, and tells the devices that
// hold them.
func (s *Service) letGoOf(ctx context.Context, q store.Queries, tx *sql.Tx, libraryID, projectID string) error {
	return s.dropFileLinks(ctx, q, tx, libraryID, ` WHERE file_id IN (SELECT id FROM files WHERE project_id = ?)
		AND page_id NOT IN (SELECT id FROM pages WHERE project_id = ?) ORDER BY id`, projectID, projectID)
}

// dropFileLinks deletes links from pages to files for good, having told the
// devices that hold them that they are deleted.
func (s *Service) dropFileLinks(ctx context.Context, q store.Queries, tx *sql.Tx, libraryID, where string, args ...any) error {
	d := s.st.DB()
	now := s.now()
	e := entities["page_file"]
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
			if err := s.follow(ctx, q, tx, "", libraryID, e, r.id, serverHLC(now), map[string]any{"deleted_at": now}, scopes[r.id], now); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM page_files WHERE id = ?"), r.id); err != nil {
			return err
		}
	}
	return nil
}

// ProjectMove asks for a project to go to another library (MoveProject).
type ProjectMove struct {
	LibraryID string
	// Private is whether it is private there; nil leaves it as it is.
	Private *bool
}

// MoveProject takes a project to another library its owner is a member of, with
// everything in it and its history. Who sees it is decided there from then on:
// the people named in it and its open invitations stay behind.
func (s *Service) MoveProject(ctx context.Context, userID, libraryID, projectID string, m ProjectMove) error {
	d := s.st.DB()
	if _, err := s.viewer(ctx, s.st, userID, libraryID); err != nil {
		return err
	}
	if m.LibraryID == libraryID {
		return fieldError("libraryId", "It is in that notebook already.")
	}
	since, err := s.st.GetChangeSeq(ctx, libraryID)
	if err != nil {
		return err
	}
	var left, came []string
	err = s.inLibraries(ctx, []string{libraryID, m.LibraryID}, func(q store.Queries, tx *sql.Tx) error {
		left, came = nil, nil
		v, err := s.viewer(ctx, q, userID, libraryID)
		if err != nil {
			return err
		}
		p, err := loadRow(ctx, tx, d.Dialect, entities["project"], projectID)
		if err != nil {
			return err
		}
		if !p.exists || p.libraryID != libraryID || !v.in(projectID).Valid() {
			return errNoProject
		}
		if !authz.CanInProject(v.in(projectID), authz.MoveProject) {
			return apperr.New(apperr.Forbidden, "Your role in this subnotebook does not allow that.")
		}
		there, err := s.viewer(ctx, q, userID, m.LibraryID)
		if err != nil {
			return err
		}
		if !there.inLibrary() {
			return apperr.New(apperr.Forbidden, "You are a guest in that notebook. Only its members can bring a subnotebook there.")
		}
		if p.values["deleted_at"] != nil {
			return apperr.New(apperr.Conflict, "This subnotebook is in the trash. Bring it back before moving it.")
		}
		private := p.values["private"] == true
		if m.Private != nil {
			private = *m.Private
		}
		target, err := q.GetLibrary(ctx, m.LibraryID)
		if err != nil {
			return err
		}
		private = private && !target.IsPersonal
		owner, _ := p.values["owner_id"].(string)
		o, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: m.LibraryID, UserID: owner})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err != nil || authz.Role(o.Role) == authz.Guest {
			owner = userID
		}
		if left, err = s.takeTo(ctx, q, tx, libraryID, p, m.LibraryID, owner, private); err != nil {
			return err
		}
		if err := projectEvent(ctx, q, userID, m.LibraryID, projectID, EventMoved, map[string]any{}, s.now()); err != nil {
			return err
		}
		people, err := everyViewer(ctx, q, m.LibraryID)
		if err != nil {
			return err
		}
		for _, v := range people {
			if !v.in(projectID).Valid() {
				continue
			}
			if err := store.ResetMember(ctx, q, m.LibraryID, v.userID); err != nil {
				return err
			}
			came = append(came, v.userID)
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.tellAccessChanged(libraryID, left)
	s.tellAccessChanged(m.LibraryID, came)
	return s.changed(ctx, libraryID, since)
}

// pageTables are the tables of what is on a page, its versions and links among
// them.
var pageTables = func() []string {
	out := []string{"page_versions", "page_links"}
	for _, e := range onPage {
		out = append(out, e.table)
	}
	return out
}()

// takeTo takes a project, with all that is in it and its history, to another
// library, where it is ownerID's. It returns those it reset in the library it
// left; the caller sees to those who see it now.
func (s *Service) takeTo(ctx context.Context, q store.Queries, tx *sql.Tx, from string, p *row, to, ownerID string, private bool) ([]string, error) {
	d := s.st.DB()
	if err := s.letGoOf(ctx, q, tx, from, p.id); err != nil {
		return nil, err
	}
	reset, err := leaveLibrary(ctx, q, from, p.id)
	if err != nil {
		return nil, err
	}
	const (
		pages = "(SELECT id FROM pages WHERE project_id = ?)"
		files = "(SELECT id FROM files WHERE project_id = ?)"
	)
	exec := func(query string, args ...any) error {
		_, err := tx.ExecContext(ctx, rebind(d.Dialect, query), args...)
		return err
	}
	// What it names of the library it leaves.
	for _, query := range []string{
		"DELETE FROM project_people WHERE project_id = ?",
		"DELETE FROM invites WHERE project_id = ?",
		"DELETE FROM notifications WHERE page_thread_id IN (SELECT id FROM page_threads WHERE page_id IN " + pages + ") OR file_id IN " + files,
		"DELETE FROM page_files WHERE page_id IN " + pages + " AND file_id NOT IN " + files,
		"UPDATE pages SET template_id = NULL WHERE project_id = ?",
		"UPDATE files SET checked_out_by = NULL, checked_out_at = NULL WHERE project_id = ?",
	} {
		if err := exec(query, slices.Repeat([]any{p.id}, strings.Count(query, "?"))...); err != nil {
			return nil, err
		}
	}
	if err := exec("UPDATE projects SET library_id = ?, private = ?, owner_id = ? WHERE id = ?", to, private, ownerID, p.id); err != nil {
		return nil, err
	}
	moves := []struct{ table, of string }{
		{"pages", "project_id = ?"}, {"folders", "project_id = ?"}, {"files", "project_id = ?"},
		{"dictionary_words", "project_id = ?"}, {"activity", "project_id = ?"}, {"file_versions", "file_id IN " + files},
	}
	for _, table := range pageTables {
		moves = append(moves, struct{ table, of string }{table, "page_id IN " + pages})
	}
	for _, t := range moves {
		if err := exec("UPDATE "+t.table+" SET library_id = ? WHERE "+t.of, to, p.id); err != nil {
			return nil, err
		}
	}
	// A word's ID is made from its library, among the rest.
	words, err := queryRows(ctx, tx, d.Dialect, entities["dictionary_word"], " WHERE project_id = ? ORDER BY id", p.id)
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
