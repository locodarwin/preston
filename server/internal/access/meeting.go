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
	// Projects are those the one asking is in, and Owners whose every project
	// of the library is.
	Projects []string
	Owners   map[string]string
	worked   map[work]bool
}

// work is someone's having done something that whoever sees it sees their name
// on: in a project, in the Unfiled of the person named in unfiled, or with
// neither in what is the library's own.
type work struct {
	project, unfiled, user string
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
		return &Meeting{me: &Person{UserID: userID}, worked: map[work]bool{}}, nil
	}
	projects, err := q.ListProjects(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	for _, b := range projects {
		m.Owners[b.ID] = b.OwnerID.String
		if m.me.In(b.ID).Valid() {
			m.Projects = append(m.Projects, b.ID)
		}
	}
	if m.me.Library != authz.Guest {
		return m, nil
	}
	return m, m.ReadWork(ctx, q, libraryID)
}

// ReadWork reads who has worked on what in the library, which In and Hidden
// ask about a guest's projects, and Knows about anyone.
func (m *Meeting) ReadWork(ctx context.Context, q store.Queries, libraryID string) error {
	workers, err := q.ListWorkers(ctx, libraryID)
	if err != nil {
		return err
	}
	for _, w := range workers {
		if w.UnfiledBy != "" && w.UnfiledBy != m.me.UserID {
			continue // nobody else is to know that it is there
		}
		m.worked[work{w.ProjectID, w.UnfiledBy, w.UserID}] = true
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
		switch {
		case w.unfiled != "":
			return true // the one asking's own
		case w.project != "":
			if m.me.Level(w.project) >= authz.See {
				return true
			}
		case authz.Can(m.me.Library, authz.EditContent):
			return true
		}
	}
	return false
}

// WhoMeets lists the others in a library who may learn that someone is in it:
// its members, and those guests with a project in common.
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
// guest, a member of the library who could open the project but never did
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
	return m.worked[work{project: projectID, user: them.UserID}]
}

// Hidden is whether someone in the library may not be named to the one
// asking: a guest is told of the people of their own projects, and of whoever
// wrote on what is in their own Unfiled. Someone who has left the library is
// named where they did something.
func (m *Meeting) Hidden(userID string) bool {
	them := m.People[userID]
	if m.me.Library != authz.Guest || them == nil || userID == m.me.UserID {
		return false
	}
	if m.worked[work{unfiled: m.me.UserID, user: userID}] {
		return false
	}
	for _, project := range m.Projects {
		if m.In(project, them) {
			return false
		}
	}
	return true
}
