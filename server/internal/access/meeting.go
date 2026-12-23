package access

import (
	"context"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
)

// Meeting is who someone may learn is in a library with them.
type Meeting struct {
	me *Person
	// People is every member of the library, by user ID.
	People map[string]*Person
	// Books are the projects the one asking is in, and Owners whose every
	// project of the library is.
	Books  []string
	Owners map[string]string
	worked map[work]bool
}

// work is someone's having done something in a part of a project that whoever
// sees the part sees their name on.
type work struct {
	project string
	part    authz.Part
	user    string
}

// Meet reads who a member of a library may learn of. Nobody, for someone who
// is not in it.
func Meet(ctx context.Context, q store.Queries, libraryID, userID string) (*Meeting, error) {
	everyone, err := Everyone(ctx, q, libraryID)
	if err != nil {
		return nil, err
	}
	m := &Meeting{People: map[string]*Person{}, Owners: map[string]string{}, worked: map[work]bool{}}
	for _, p := range everyone {
		m.People[p.UserID] = p
	}
	if m.me = m.People[userID]; m.me == nil {
		return &Meeting{me: &Person{UserID: userID}}, nil
	}
	books, err := q.ListBooks(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	for _, b := range books {
		m.Owners[b.ID] = b.OwnerID.String
		if m.me.In(b.ID).Valid() {
			m.Books = append(m.Books, b.ID)
		}
	}
	if m.me.Library != authz.Guest {
		return m, nil
	}
	return m, m.ReadWork(ctx, q, libraryID)
}

// ReadWork reads who has worked on what in the library, which In and Hidden
// ask about a guest's books, and Knows about anyone.
func (m *Meeting) ReadWork(ctx context.Context, q store.Queries, libraryID string) error {
	workers, err := q.ListWorkers(ctx, libraryID)
	if err != nil {
		return err
	}
	for _, w := range workers {
		m.worked[work{w.ProjectID, authz.Part(w.Part), w.UserID}] = true
	}
	return nil
}

// Knows is whether the one asking sees something someone has worked on, once
// ReadWork has read it.
func (m *Meeting) Knows(userID string) bool {
	for w := range m.worked {
		if w.user != userID {
			continue
		}
		if w.project == "" && authz.Can(m.me.Library, authz.EditContent) || w.project != "" && m.me.Level(w.project, w.part) >= authz.See {
			return true
		}
	}
	return false
}

// WhoMeets lists the others in a library who may learn that someone is in it:
// its members, and those guests with a book in common.
func WhoMeets(ctx context.Context, q store.Queries, libraryID, userID string) ([]string, error) {
	everyone, err := q.ListMemberRoles(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, p := range everyone {
		if p.UserID == userID {
			continue
		}
		if authz.Role(p.Role) == authz.Guest {
			seen, err := Meet(ctx, q, libraryID, p.UserID)
			if err != nil {
				return nil, err
			}
			if seen.People[userID] == nil || seen.Hidden(userID) {
				continue
			}
		}
		out = append(out, p.UserID)
	}
	return out, nil
}

// Worked is whether someone has worked on a project, once ReadWork has read
// it.
func (m *Meeting) Worked(projectID, userID string) bool {
	for w := range m.worked {
		if w.user == userID && w.project == projectID {
			return true
		}
	}
	return false
}

// In is whether the one asking may learn that someone is in a project. To a
// guest, a member of the library who could open the book but never did
// anything in what the guest sees of it is not in it: that they are in the
// library is not a guest's to know.
func (m *Meeting) In(projectID string, them *Person) bool {
	mine := m.me.In(projectID)
	if !mine.Meets(them.In(projectID)) {
		return false
	}
	if m.me.Library != authz.Guest || them.Belongs(projectID) {
		return true
	}
	for _, part := range authz.Parts {
		if m.me.Level(projectID, part) >= authz.See && m.worked[work{projectID, part, them.UserID}] {
			return true
		}
	}
	return false
}

// Hidden is whether someone in the library may not be named to the one
// asking: a guest is told of the people of their own books. Someone who has
// left the library is named where they did something.
func (m *Meeting) Hidden(userID string) bool {
	them := m.People[userID]
	if m.me.Library != authz.Guest || them == nil || userID == m.me.UserID {
		return false
	}
	for _, book := range m.Books {
		if m.In(book, them) {
			return false
		}
	}
	return true
}
