// Package access reads what the members of a library are in each of its
// projects. What a role may do is authz's to say; this is only who has which.
package access

import (
	"context"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// Person is one member of a library, with what they are in its projects.
type Person struct {
	UserID  string
	Library authz.Role
	// projects are those where their role is not simply what the library makes
	// them: private ones, their own, and those they were given.
	projects map[string]project
}

type project struct {
	role authz.ProjectRole
	// theirs is whether they own it or were given a role in it.
	theirs bool
	given  authz.ProjectRole
}

// Of reads one member's projects.
func Of(ctx context.Context, q store.Queries, libraryID, userID string, role authz.Role) (*Person, error) {
	rows, err := q.ListProjectsOf(ctx, sqlitedb.ListProjectsOfParams{LibraryID: libraryID, UserID: userID})
	if err != nil {
		return nil, err
	}
	p := &Person{UserID: userID, Library: role, projects: make(map[string]project, len(rows))}
	for _, r := range rows {
		p.add(r.ID, r.OwnerID.String == userID, r.Private, authz.ProjectRole(r.Given.String))
	}
	return p, nil
}

// Everyone reads every member of a library, by user ID.
func Everyone(ctx context.Context, q store.Queries, libraryID string) ([]*Person, error) {
	members, err := q.ListMemberRoles(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	projects, err := q.ListProjects(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	given, err := q.ListProjectPeople(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	type key struct{ project, user string }
	roles := make(map[key]authz.ProjectRole, len(given))
	for _, g := range given {
		roles[key{g.ProjectID, g.UserID}] = authz.ProjectRole(g.Role)
	}
	out := make([]*Person, 0, len(members))
	for _, m := range members {
		p := &Person{UserID: m.UserID, Library: authz.Role(m.Role), projects: map[string]project{}}
		for _, b := range projects {
			role, owns := roles[key{b.ID, m.UserID}], b.OwnerID.String == m.UserID
			if role.Valid() || owns || b.Private {
				p.add(b.ID, owns, b.Private, role)
			}
		}
		out = append(out, p)
	}
	return out, nil
}

func (p *Person) add(projectID string, owns, private bool, given authz.ProjectRole) {
	p.projects[projectID] = project{role: authz.InProject(p.Library, owns, private, given), theirs: owns || given.Valid(), given: given}
}

// In is their role in a project of the library. One it was not told of is a
// project like any other, or none at all.
func (p *Person) In(projectID string) authz.ProjectRole {
	if b, ok := p.projects[projectID]; ok {
		return b.role
	}
	return authz.InProject(p.Library, false, false, authz.NotInProject)
}

// Level is what they may do with what is in a project.
func (p *Person) Level(projectID string) authz.Level { return p.In(projectID).Level() }

// Own notes a project they just made.
func (p *Person) Own(projectID string) { p.add(projectID, true, false, authz.NotInProject) }

// Given is the role they were given in each project they were given one in.
func (p *Person) Given() map[string]authz.ProjectRole {
	out := map[string]authz.ProjectRole{}
	for id, b := range p.projects {
		if b.given.Valid() {
			out[id] = b.given
		}
	}
	return out
}

// Belongs is whether they are in a project themselves, by owning it or by a
// role they were given, rather than through the library.
func (p *Person) Belongs(projectID string) bool { return p.projects[projectID].theirs }

// Knows is whether a private project was there when their projects were read.
func (p *Person) Knows(projectID string) bool { _, ok := p.projects[projectID]; return ok }

// Listed calls fn with each project whose role for them is not simply what
// the library makes them.
func (p *Person) Listed(fn func(projectID string, role authz.ProjectRole)) {
	for id, b := range p.projects {
		fn(id, b.role)
	}
}
