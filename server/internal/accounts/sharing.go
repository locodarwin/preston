package accounts

// Who is in a book, and who may change that: its owner, and in a book that is
// not private the library's owners and admins too (authz.ManagePeople). Each
// change of someone's role resets their copy of the library, so that their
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
)

// ProjectGuest is one of a library's guests, and whether a project is
// shared with them (SharedAt set).
type ProjectGuest = sqlitedb.ListProjectGuestsRow

// BookPerson is someone in a book, as the person asking may know them.
type BookPerson struct {
	ID     string
	Name   string
	Avatar sql.NullString
	Role   authz.BookRole
	// ThroughLibrary marks someone there for what they are in the library:
	// their role in the book is not the book's to change.
	ThroughLibrary bool
	// Email is empty unless the person asking manages the book's people.
	Email string
}

var errNoProject = fail(NotFound, "No such project.")

// book is a project and what someone is in it, for whoever may do action
// there. A project someone is not in, one in the trash and one that never was
// are all none.
func (s *Service) book(ctx context.Context, q store.Queries, userID, libraryID, projectID string, action authz.BookAction) (sqlitedb.GetProjectRow, authz.BookRole, error) {
	p, role, err := s.inBook(ctx, q, userID, libraryID, projectID)
	if err == nil && !authz.CanInBook(role, action) {
		err = fail(Forbidden, "Your role in this book does not allow that.")
	}
	return p, role, err
}

func (s *Service) inBook(ctx context.Context, q store.Queries, userID, libraryID, projectID string) (sqlitedb.GetProjectRow, authz.BookRole, error) {
	_, library, err := s.access(ctx, q, userID, libraryID, authz.ViewLibrary)
	if err != nil {
		return sqlitedb.GetProjectRow{}, "", err
	}
	p, err := q.GetProject(ctx, projectID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && (p.LibraryID != libraryID || p.DeletedAt.Valid) {
		return p, "", errNoProject
	}
	if err != nil {
		return p, "", err
	}
	role, err := roleIn(ctx, q, p, userID, library)
	if err == nil && !role.Valid() {
		err = errNoProject
	}
	return p, role, err
}

func roleIn(ctx context.Context, q store.Queries, p sqlitedb.GetProjectRow, userID string, library authz.Role) (authz.BookRole, error) {
	given, err := q.GivenInProject(ctx, sqlitedb.GivenInProjectParams{ProjectID: p.ID, UserID: userID})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	return authz.InBook(library, p.OwnerID.String == userID, p.Private, authz.BookRole(given)), nil
}

// BookPeople lists who is in a book, as far as the person asking may know
// (authz.Meets), its owner first and then by role.
func (s *Service) BookPeople(ctx context.Context, userID, libraryID, projectID string) ([]BookPerson, error) {
	p, mine, err := s.inBook(ctx, s.st, userID, libraryID, projectID)
	if err != nil {
		return nil, err
	}
	members, err := s.st.ListMembers(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	seen, err := access.Meet(ctx, s.st, libraryID, userID)
	if err != nil {
		return nil, err
	}
	out := []BookPerson{}
	for _, m := range members {
		them := seen.People[m.ID]
		if them == nil || m.ID != userID && !seen.In(projectID, them) {
			continue
		}
		role := them.In(projectID)
		if !role.Valid() {
			continue
		}
		b := BookPerson{ID: m.ID, Name: m.Name, Avatar: m.Avatar, Role: role, ThroughLibrary: !them.Belongs(projectID)}
		if p.OwnerID.String != m.ID && role == authz.BookOwner {
			b.ThroughLibrary = true
		}
		if authz.CanInBook(mine, authz.ManagePeople) {
			b.Email = m.Email
		}
		out = append(out, b)
	}
	slices.SortStableFunc(out, func(a, b BookPerson) int {
		if a.ThroughLibrary != b.ThroughLibrary {
			if a.ThroughLibrary {
				return 1
			}
			return -1
		}
		if a.Role != b.Role {
			return slices.Index(authz.BookRoles, a.Role) - slices.Index(authz.BookRoles, b.Role)
		}
		return strings.Compare(a.Name, b.Name)
	})
	return out, nil
}

// ProjectGuests lists a library's guests with whether each is in the project.
func (s *Service) ProjectGuests(ctx context.Context, userID, libraryID, projectID string) ([]ProjectGuest, error) {
	if _, _, err := s.book(ctx, s.st, userID, libraryID, projectID, authz.ManagePeople); err != nil {
		return nil, err
	}
	return s.st.ListProjectGuests(ctx, sqlitedb.ListProjectGuestsParams{LibraryID: libraryID, ProjectID: projectID})
}

// ShareProject makes a guest a co-author of a project (on), unless they are
// in it already, or takes them out of it.
func (s *Service) ShareProject(ctx context.Context, userID, libraryID, projectID, guestID string, on bool) error {
	if !on {
		return s.LeaveBook(ctx, userID, libraryID, projectID, guestID)
	}
	return s.setBookRole(ctx, userID, libraryID, projectID, guestID, authz.CoAuthor, true)
}

// SetBookRole gives someone in the library a role in a book, or changes the
// one they have. The role of its owner changes by handing the book over
// (syncer.HandOver).
func (s *Service) SetBookRole(ctx context.Context, userID, libraryID, projectID, personID string, role authz.BookRole) error {
	if !role.Valid() || role == authz.BookOwner {
		return fail(Invalid, "%q is not a role someone can be given in a book.", role)
	}
	return s.setBookRole(ctx, userID, libraryID, projectID, personID, role, false)
}

// setBookRole is SetBookRole; with onlyNew it leaves a role that is there.
func (s *Service) setBookRole(ctx context.Context, userID, libraryID, projectID, personID string, role authz.BookRole, onlyNew bool) error {
	return s.changeBook(ctx, userID, libraryID, projectID, personID, func(q store.Queries, p sqlitedb.GetProjectRow) (bool, error) {
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{LibraryID: libraryID, UserID: personID})
		if errors.Is(err, sql.ErrNoRows) {
			return false, fail(NotFound, "That person is not a member of this library.")
		}
		if err != nil {
			return false, err
		}
		if p.OwnerID.String == personID {
			return false, fail(Invalid, "They own this book. Hand it to someone else first.")
		}
		if !p.Private && authz.Role(m.Role) != authz.Guest {
			return false, fail(Invalid, "Members are co-authors of every book that is not private; only guests are given roles in one.")
		}
		had, err := q.GivenInProject(ctx, sqlitedb.GivenInProjectParams{ProjectID: projectID, UserID: personID})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
		if err == nil && (onlyNew || had == string(role)) {
			return false, nil
		}
		return true, q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{
			ProjectID: projectID, UserID: personID, Role: string(role), AddedBy: sql.NullString{String: userID, Valid: true}, Now: store.Now(),
		})
	})
}

// LeaveBook takes someone out of a book. Anyone may take themselves out of
// one they were given.
func (s *Service) LeaveBook(ctx context.Context, userID, libraryID, projectID, personID string) error {
	return s.changeBook(ctx, userID, libraryID, projectID, personID, func(q store.Queries, _ sqlitedb.GetProjectRow) (bool, error) {
		n, err := q.DeleteProjectPerson(ctx, sqlitedb.DeleteProjectPersonParams{ProjectID: projectID, UserID: personID})
		if err != nil || n == 0 {
			return false, err
		}
		return true, q.DeleteGuestProjectNotifications(ctx, sqlitedb.DeleteGuestProjectNotificationsParams{
			UserID: personID, ProjectID: sql.NullString{String: projectID, Valid: true}})
	})
}

// changeBook runs a change to one person's role in a book, for someone who
// manages its people or for that person themselves, and resets their copy of the
// library if it changed anything.
func (s *Service) changeBook(ctx context.Context, userID, libraryID, projectID, personID string, change func(store.Queries, sqlitedb.GetProjectRow) (bool, error)) error {
	// Who knew of them there before is told as well as who does after.
	knew, err := access.WhoMeets(ctx, s.st, libraryID, personID)
	if err != nil {
		return err
	}
	changed := false
	err = s.st.InTx(ctx, func(q store.Queries) error {
		changed = false
		// First, so that what syncs meanwhile has gone by either the access
		// from before or the access from after (LockLibrary, in queries.sql).
		if err := q.LockLibrary(ctx, libraryID); err != nil {
			return err
		}
		p, role, err := s.inBook(ctx, q, userID, libraryID, projectID)
		if err != nil {
			return err
		}
		if personID != userID && !authz.CanInBook(role, authz.ManagePeople) {
			return fail(Forbidden, "Your role in this book does not allow that.")
		}
		if changed, err = change(q, p); err != nil || !changed {
			return err
		}
		return store.ResetMember(ctx, q, libraryID, personID)
	})
	if err == nil && changed {
		s.events.AccessChanged(libraryID, personID)
		// Who can reach the project changed, so who can be mentioned on it did.
		s.events.PeopleChanged(knew...)
		s.peopleChanged(ctx, personID)
	}
	return err
}

// Person is someone in a library as anyone in it may know them: a name
// and a picture, no email address. A guest's Projects are those they are
// given, as far as the one asking may know.
type Person struct {
	ID       string
	Name     string
	Avatar   sql.NullString
	Guest    bool
	Projects []string
}

// People lists who the asker can see in a library. Members see every other
// member and every guest, and of a guest's projects those they are in
// themselves. A guest sees the people of their own books (BookPeople).
func (s *Service) People(ctx context.Context, userID, libraryID string) ([]Person, error) {
	_, actor, err := s.access(ctx, s.st, userID, libraryID, authz.ViewPeople)
	if err != nil {
		return nil, err
	}
	members, err := s.st.ListMembers(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	seen, err := access.Meet(ctx, s.st, libraryID, userID)
	if err != nil {
		return nil, err
	}
	out := make([]Person, 0, len(members))
	for _, m := range members {
		them := seen.People[m.ID]
		if them == nil {
			continue // joined since
		}
		p := Person{ID: m.ID, Name: m.Name, Avatar: m.Avatar, Guest: m.Role == string(authz.Guest)}
		met := m.ID == userID
		for _, book := range seen.Books {
			if m.ID != userID && !seen.In(book, them) {
				continue
			}
			met = true
			if p.Guest && them.In(book).Valid() {
				p.Projects = append(p.Projects, book)
			}
		}
		if actor != authz.Guest || met {
			out = append(out, p)
		}
	}
	return out, nil
}

// sharedBy is what a guest's library is called: its own name says what else
// is in it.
func (s *Service) sharedBy(ctx context.Context, libraryID, userID string) (string, error) {
	seen, err := access.Meet(ctx, s.st, libraryID, userID)
	if err != nil {
		return "", err
	}
	var names []string
	for _, book := range seen.Books {
		owner := seen.Owners[book]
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
