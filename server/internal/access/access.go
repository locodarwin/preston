// Package access reads what the members of a library are in each of its
// books. What a role may do is authz's to say; this is only who has which.
package access

import (
	"context"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// Person is one member of a library, with what they are in its books.
type Person struct {
	UserID  string
	Library authz.Role
	// books are the projects where their role is not simply what the library
	// makes them: private ones, their own, and those they were given.
	books map[string]book
}

type book struct {
	role authz.BookRole
	// theirs is whether they own it or were given a role in it.
	theirs bool
	given  authz.BookRole
}

// Of reads one member's books.
func Of(ctx context.Context, q store.Queries, libraryID, userID string, role authz.Role) (*Person, error) {
	rows, err := q.ListBooksOf(ctx, sqlitedb.ListBooksOfParams{LibraryID: libraryID, UserID: userID})
	if err != nil {
		return nil, err
	}
	p := &Person{UserID: userID, Library: role, books: make(map[string]book, len(rows))}
	for _, r := range rows {
		p.add(r.ID, r.OwnerID.String == userID, r.Private, authz.BookRole(r.Given.String))
	}
	return p, nil
}

// Everyone reads every member of a library, by user ID.
func Everyone(ctx context.Context, q store.Queries, libraryID string) ([]*Person, error) {
	members, err := q.ListMemberRoles(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	books, err := q.ListBooks(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	given, err := q.ListBookPeople(ctx, libraryID)
	if err != nil {
		return nil, err
	}
	type key struct{ project, user string }
	roles := make(map[key]authz.BookRole, len(given))
	for _, g := range given {
		roles[key{g.ProjectID, g.UserID}] = authz.BookRole(g.Role)
	}
	out := make([]*Person, 0, len(members))
	for _, m := range members {
		p := &Person{UserID: m.UserID, Library: authz.Role(m.Role), books: map[string]book{}}
		for _, b := range books {
			role, owns := roles[key{b.ID, m.UserID}], b.OwnerID.String == m.UserID
			if role.Valid() || owns || b.Private {
				p.add(b.ID, owns, b.Private, role)
			}
		}
		out = append(out, p)
	}
	return out, nil
}

func (p *Person) add(projectID string, owns, private bool, given authz.BookRole) {
	p.books[projectID] = book{role: authz.InBook(p.Library, owns, private, given), theirs: owns || given.Valid(), given: given}
}

// In is their role in a project of the library. One it was not told of is a
// project like any other, or none at all.
func (p *Person) In(projectID string) authz.BookRole {
	if b, ok := p.books[projectID]; ok {
		return b.role
	}
	return authz.InBook(p.Library, false, false, authz.NotInBook)
}

// Level is what they may do with a part of a project.
func (p *Person) Level(projectID string, part authz.Part) authz.Level {
	return authz.InPart(p.Library, p.In(projectID), part)
}

// Own notes a project they just made.
func (p *Person) Own(projectID string) { p.add(projectID, true, false, authz.NotInBook) }

// Given is the role they were given in each project they were given one in.
func (p *Person) Given() map[string]authz.BookRole {
	out := map[string]authz.BookRole{}
	for id, b := range p.books {
		if b.given.Valid() {
			out[id] = b.given
		}
	}
	return out
}

// Belongs is whether they are in a project themselves, by owning it or by a
// role they were given, rather than through the library.
func (p *Person) Belongs(projectID string) bool { return p.books[projectID].theirs }

// Knows is whether a private project was there when their books were read.
func (p *Person) Knows(projectID string) bool { _, ok := p.books[projectID]; return ok }

// Listed calls fn with each project whose role for them is not simply what
// the library makes them.
func (p *Person) Listed(fn func(projectID string, role authz.BookRole)) {
	for id, b := range p.books {
		fn(id, b.role)
	}
}
