package accounts

// Who is in a subnotebook, and who may change that: its owner, and in one that is
// not private the notebook's owners and admins too (authz.ManagePeople). Each
// change of someone's role resets their copy of the notebook, so that their
// devices load it afresh under the new one.

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

// SubnotebookGuest is one of a notebook's guests, and whether a subnotebook is
// shared with them (SharedAt set).
type SubnotebookGuest = sqlitedb.ListSubnotebookGuestsRow

// SubnotebookPerson is someone in a subnotebook, as the person asking may know them.
type SubnotebookPerson struct {
	ID     string
	Name   string
	Avatar sql.NullString
	Role   authz.SubnotebookRole
	// ThroughNotebook marks someone there for what they are in the notebook:
	// their role in the subnotebook is not the subnotebook's to change.
	ThroughNotebook bool
	// Email is empty unless the person asking manages the subnotebook's people.
	Email string
}

var errNoSubnotebook = fail(NotFound, "No such subnotebook.")

// subnotebook is a subnotebook and what someone is in it, for whoever may do action
// there. A subnotebook someone is not in, one in the trash and one that never was
// are all none.
func (s *Service) subnotebook(ctx context.Context, q store.Queries, userID, notebookID, subnotebookID string, action authz.SubnotebookAction) (sqlitedb.GetSubnotebookRow, authz.SubnotebookRole, error) {
	p, role, err := s.inSubnotebook(ctx, q, userID, notebookID, subnotebookID)
	if err == nil && !authz.CanInSubnotebook(role, action) {
		err = fail(Forbidden, "Your role in this subnotebook does not allow that.")
	}
	return p, role, err
}

func (s *Service) inSubnotebook(ctx context.Context, q store.Queries, userID, notebookID, subnotebookID string) (sqlitedb.GetSubnotebookRow, authz.SubnotebookRole, error) {
	_, notebook, err := s.access(ctx, q, userID, notebookID, authz.ViewNotebook)
	if err != nil {
		return sqlitedb.GetSubnotebookRow{}, "", err
	}
	p, err := q.GetSubnotebook(ctx, subnotebookID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && (p.NotebookID != notebookID || p.DeletedAt.Valid) {
		return p, "", errNoSubnotebook
	}
	if err != nil {
		return p, "", err
	}
	role, err := roleIn(ctx, q, p, userID, notebook)
	if err == nil && !role.Valid() {
		err = errNoSubnotebook
	}
	return p, role, err
}

func roleIn(ctx context.Context, q store.Queries, p sqlitedb.GetSubnotebookRow, userID string, notebook authz.Role) (authz.SubnotebookRole, error) {
	given, err := q.GivenInSubnotebook(ctx, sqlitedb.GivenInSubnotebookParams{SubnotebookID: p.ID, UserID: userID})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	return authz.InSubnotebook(notebook, p.OwnerID.String == userID, p.Private, authz.SubnotebookRole(given)), nil
}

// SubnotebookPeople lists who is in a subnotebook, as far as the person asking may know
// (authz.Meets), its owner first and then by role.
func (s *Service) SubnotebookPeople(ctx context.Context, userID, notebookID, subnotebookID string) ([]SubnotebookPerson, error) {
	p, mine, err := s.inSubnotebook(ctx, s.st, userID, notebookID, subnotebookID)
	if err != nil {
		return nil, err
	}
	members, err := s.st.ListMembers(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	seen, err := access.Meet(ctx, s.st, notebookID, userID)
	if err != nil {
		return nil, err
	}
	out := []SubnotebookPerson{}
	for _, m := range members {
		them := seen.People[m.ID]
		if them == nil || m.ID != userID && !seen.In(subnotebookID, them) {
			continue
		}
		role := them.In(subnotebookID)
		if !role.Valid() {
			continue
		}
		b := SubnotebookPerson{ID: m.ID, Name: m.Name, Avatar: m.Avatar, Role: role, ThroughNotebook: !them.Belongs(subnotebookID)}
		if p.OwnerID.String != m.ID && role == authz.SubnotebookOwner {
			b.ThroughNotebook = true
		}
		if authz.CanInSubnotebook(mine, authz.ManagePeople) {
			b.Email = m.Email
		}
		out = append(out, b)
	}
	slices.SortStableFunc(out, func(a, b SubnotebookPerson) int {
		if a.ThroughNotebook != b.ThroughNotebook {
			if a.ThroughNotebook {
				return 1
			}
			return -1
		}
		if a.Role != b.Role {
			return slices.Index(authz.SubnotebookRoles, a.Role) - slices.Index(authz.SubnotebookRoles, b.Role)
		}
		return strings.Compare(a.Name, b.Name)
	})
	return out, nil
}

// SubnotebookGuests lists a notebook's guests with whether each is in the subnotebook.
func (s *Service) SubnotebookGuests(ctx context.Context, userID, notebookID, subnotebookID string) ([]SubnotebookGuest, error) {
	if _, _, err := s.subnotebook(ctx, s.st, userID, notebookID, subnotebookID, authz.ManagePeople); err != nil {
		return nil, err
	}
	return s.st.ListSubnotebookGuests(ctx, sqlitedb.ListSubnotebookGuestsParams{NotebookID: notebookID, SubnotebookID: subnotebookID})
}

// ShareSubnotebook makes a guest an editor of a subnotebook (on), unless they are
// in it already, or takes them out of it.
func (s *Service) ShareSubnotebook(ctx context.Context, userID, notebookID, subnotebookID, guestID string, on bool) error {
	if !on {
		return s.LeaveSubnotebook(ctx, userID, notebookID, subnotebookID, guestID)
	}
	return s.setSubnotebookRole(ctx, userID, notebookID, subnotebookID, guestID, authz.Editor, true)
}

// SetSubnotebookRole gives someone in the notebook a role in a subnotebook, or changes the
// one they have. The role of its owner changes by handing the subnotebook over
// (syncer.HandOver).
func (s *Service) SetSubnotebookRole(ctx context.Context, userID, notebookID, subnotebookID, personID string, role authz.SubnotebookRole) error {
	if !role.Valid() || role == authz.SubnotebookOwner {
		return fail(Invalid, "%q is not a role someone can be given in a subnotebook.", role)
	}
	return s.setSubnotebookRole(ctx, userID, notebookID, subnotebookID, personID, role, false)
}

// setSubnotebookRole is SetSubnotebookRole; with onlyNew it leaves a role that is there.
func (s *Service) setSubnotebookRole(ctx context.Context, userID, notebookID, subnotebookID, personID string, role authz.SubnotebookRole, onlyNew bool) error {
	return s.changeSubnotebook(ctx, userID, notebookID, subnotebookID, personID, func(q store.Queries, p sqlitedb.GetSubnotebookRow) (bool, error) {
		if err := notPersonal(ctx, q, notebookID); err != nil {
			return false, err
		}
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: personID})
		if errors.Is(err, sql.ErrNoRows) {
			return false, fail(NotFound, "That person is not a member of this notebook.")
		}
		if err != nil {
			return false, err
		}
		if p.OwnerID.String == personID {
			return false, fail(Invalid, "They own this subnotebook. Hand it to someone else first.")
		}
		if !p.Private && authz.Role(m.Role) != authz.Guest {
			return false, fail(Invalid, "Members can edit every subnotebook that is not private; only guests are given roles in one.")
		}
		had, err := q.GivenInSubnotebook(ctx, sqlitedb.GivenInSubnotebookParams{SubnotebookID: subnotebookID, UserID: personID})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
		if err == nil && (onlyNew || had == string(role)) {
			return false, nil
		}
		return true, q.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{
			SubnotebookID: subnotebookID, UserID: personID, Role: string(role), AddedBy: sql.NullString{String: userID, Valid: true}, Now: store.Now(),
		})
	})
}

// LeaveSubnotebook takes someone out of a subnotebook. Anyone may take themselves out of
// one they were given.
func (s *Service) LeaveSubnotebook(ctx context.Context, userID, notebookID, subnotebookID, personID string) error {
	return s.changeSubnotebook(ctx, userID, notebookID, subnotebookID, personID, func(q store.Queries, _ sqlitedb.GetSubnotebookRow) (bool, error) {
		n, err := q.DeleteSubnotebookPerson(ctx, sqlitedb.DeleteSubnotebookPersonParams{SubnotebookID: subnotebookID, UserID: personID})
		if err != nil || n == 0 {
			return false, err
		}
		return true, q.DeleteGuestSubnotebookNotifications(ctx, sqlitedb.DeleteGuestSubnotebookNotificationsParams{
			UserID: personID, SubnotebookID: sql.NullString{String: subnotebookID, Valid: true}})
	})
}

// changeSubnotebook runs a change to one person's role in a subnotebook, for someone who
// manages its people or for that person themselves, and resets their copy of the
// notebook if it changed anything.
func (s *Service) changeSubnotebook(ctx context.Context, userID, notebookID, subnotebookID, personID string, change func(store.Queries, sqlitedb.GetSubnotebookRow) (bool, error)) error {
	// Who knew of them there before is told as well as who does after.
	knew, err := access.WhoMeets(ctx, s.st, notebookID, personID)
	if err != nil {
		return err
	}
	changed := false
	err = s.st.InTx(ctx, func(q store.Queries) error {
		changed = false
		// First, so that what syncs meanwhile has gone by either the access
		// from before or the access from after (LockNotebook, in queries.sql).
		if err := q.LockNotebook(ctx, notebookID); err != nil {
			return err
		}
		p, role, err := s.inSubnotebook(ctx, q, userID, notebookID, subnotebookID)
		if err != nil {
			return err
		}
		if personID != userID && !authz.CanInSubnotebook(role, authz.ManagePeople) {
			return fail(Forbidden, "Your role in this subnotebook does not allow that.")
		}
		if changed, err = change(q, p); err != nil || !changed {
			return err
		}
		return store.ResetMember(ctx, q, notebookID, personID)
	})
	if err == nil && changed {
		s.events.AccessChanged(notebookID, personID)
		// Who can reach the subnotebook changed, so who can be mentioned on it did.
		s.events.PeopleChanged(knew...)
		s.peopleChanged(ctx, personID)
	}
	return err
}

// Person is someone in a notebook as anyone in it may know them: a name
// and a picture, no email address. A guest's Subnotebooks are those they are
// given, as far as the one asking may know.
type Person struct {
	ID           string
	Name         string
	Avatar       sql.NullString
	Guest        bool
	Subnotebooks []string
}

// People lists who the asker can see in a notebook. Members see every other
// member and every guest, and of a guest's subnotebooks those they are in
// themselves. A guest sees the people of their own subnotebooks (SubnotebookPeople).
func (s *Service) People(ctx context.Context, userID, notebookID string) ([]Person, error) {
	return s.people(ctx, userID, notebookID, nil)
}

// PeopleWithin is People for a request: with a token for chosen places, those who are in
// the subnotebooks among them.
func (s *Service) PeopleWithin(ctx context.Context, a *Authenticated, notebookID string) ([]Person, error) {
	given, whole := a.Within(notebookID)
	if whole {
		return s.people(ctx, a.User.ID, notebookID, nil)
	}
	only := map[string]bool{}
	for _, p := range given {
		if p.Kind == places.Subnotebook {
			only[p.Subnotebook] = true
		}
	}
	return s.people(ctx, a.User.ID, notebookID, only)
}

func (s *Service) people(ctx context.Context, userID, notebookID string, only map[string]bool) ([]Person, error) {
	_, actor, err := s.access(ctx, s.st, userID, notebookID, authz.ViewPeople)
	if err != nil {
		return nil, err
	}
	members, err := s.st.ListMembers(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	seen, err := access.Meet(ctx, s.st, notebookID, userID)
	if err != nil {
		return nil, err
	}
	if only != nil {
		seen.Subnotebooks = slices.DeleteFunc(seen.Subnotebooks, func(id string) bool { return !only[id] })
	}
	out := make([]Person, 0, len(members))
	for _, m := range members {
		them := seen.People[m.ID]
		if them == nil {
			continue // joined since
		}
		p := Person{ID: m.ID, Name: m.Name, Avatar: m.Avatar, Guest: m.Role == string(authz.Guest)}
		met := m.ID == userID
		for _, subnotebook := range seen.Subnotebooks {
			if m.ID != userID && !seen.In(subnotebook, them) {
				continue
			}
			met = true
			if p.Guest && them.In(subnotebook).Valid() {
				p.Subnotebooks = append(p.Subnotebooks, subnotebook)
			}
		}
		if actor != authz.Guest && only == nil || met {
			out = append(out, p)
		}
	}
	return out, nil
}

// sharedBy is what a guest's notebook is called: its own name says what else
// is in it. Only the subnotebooks within reach count.
func (s *Service) sharedBy(ctx context.Context, notebookID, userID string, within func(notebookID string) ([]places.Place, bool)) (string, error) {
	seen, err := access.Meet(ctx, s.st, notebookID, userID)
	if err != nil {
		return "", err
	}
	given, whole := within(notebookID)
	var names []string
	for _, subnotebook := range seen.Subnotebooks {
		if !whole && !slices.Contains(given, places.Place{Kind: places.Subnotebook, Subnotebook: subnotebook}) {
			continue
		}
		owner := seen.Owners[subnotebook]
		if owner == "" || owner == userID {
			continue
		}
		u, err := s.st.GetUser(ctx, owner)
		if err != nil {
			return "", err
		}
		if !slices.Contains(names, u.Name) {
			names = append(names, u.Name)
		}
	}
	slices.Sort(names)
	switch len(names) {
	case 0:
		return "Shared with you", nil
	case 1:
		return "Shared by " + names[0], nil
	}
	return "Shared by " + strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1], nil
}
