// Package access reads what the members of a notebook are in each of its
// subnotebooks. What a role may do is authz's to say; this is only who has which.
package access

import (
	"context"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// Person is one member of a notebook, with what they are in its subnotebooks.
type Person struct {
	UserID   string
	Notebook authz.Role
	// subnotebooks are those where their role is not simply what the notebook makes
	// them: private ones, their own, and those they were given.
	subnotebooks map[string]subnotebook
	// only are the subnotebooks that are spoken of, or nil for all (Only).
	only map[string]bool
}

type subnotebook struct {
	role authz.SubnotebookRole
	// theirs is whether they own it or were given a role in it.
	theirs bool
	given  authz.SubnotebookRole
}

// Of reads one member's subnotebooks.
func Of(ctx context.Context, q store.Queries, notebookID, userID string, role authz.Role) (*Person, error) {
	rows, err := q.ListSubnotebooksOf(ctx, sqlitedb.ListSubnotebooksOfParams{NotebookID: notebookID, UserID: userID})
	if err != nil {
		return nil, err
	}
	p := &Person{UserID: userID, Notebook: role, subnotebooks: make(map[string]subnotebook, len(rows))}
	for _, r := range rows {
		p.add(r.ID, r.OwnerID.String == userID, r.Private, authz.SubnotebookRole(r.Given.String))
	}
	return p, nil
}

// Everyone reads every member of a notebook, by user ID.
func Everyone(ctx context.Context, q store.Queries, notebookID string) ([]*Person, error) {
	members, err := q.ListMemberRoles(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	subnotebooks, err := q.ListSubnotebooks(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	given, err := q.ListSubnotebookPeople(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	type key struct{ subnotebook, user string }
	roles := make(map[key]authz.SubnotebookRole, len(given))
	for _, g := range given {
		roles[key{g.SubnotebookID, g.UserID}] = authz.SubnotebookRole(g.Role)
	}
	out := make([]*Person, 0, len(members))
	for _, m := range members {
		p := &Person{UserID: m.UserID, Notebook: authz.Role(m.Role), subnotebooks: map[string]subnotebook{}}
		for _, b := range subnotebooks {
			role, owns := roles[key{b.ID, m.UserID}], b.OwnerID.String == m.UserID
			if role.Valid() || owns || b.Private {
				p.add(b.ID, owns, b.Private, role)
			}
		}
		out = append(out, p)
	}
	return out, nil
}

func (p *Person) add(subnotebookID string, owns, private bool, given authz.SubnotebookRole) {
	p.subnotebooks[subnotebookID] = subnotebook{role: authz.InSubnotebook(p.Notebook, owns, private, given), theirs: owns || given.Valid(), given: given}
}

// In is their role in a subnotebook of the notebook. One it was not told of is a
// subnotebook like any other, or none at all.
func (p *Person) In(subnotebookID string) authz.SubnotebookRole {
	if p.only != nil && !p.only[subnotebookID] {
		return authz.NotInSubnotebook
	}
	if b, ok := p.subnotebooks[subnotebookID]; ok {
		return b.role
	}
	return authz.InSubnotebook(p.Notebook, false, false, authz.NotInSubnotebook)
}

// Only narrows them to some subnotebooks: they are in no other from here on.
func (p *Person) Only(subnotebookIDs map[string]bool) { p.only = subnotebookIDs }

// Level is what they may do with what is in a subnotebook.
func (p *Person) Level(subnotebookID string) authz.Level { return p.In(subnotebookID).Level() }

// Own notes a subnotebook they just made.
func (p *Person) Own(subnotebookID string) { p.add(subnotebookID, true, false, authz.NotInSubnotebook) }

// Given is the role they were given in each subnotebook they were given one in.
func (p *Person) Given() map[string]authz.SubnotebookRole {
	out := map[string]authz.SubnotebookRole{}
	for id, b := range p.subnotebooks {
		if b.given.Valid() && p.In(id).Valid() {
			out[id] = b.given
		}
	}
	return out
}

// Belongs is whether they are in a subnotebook themselves, by owning it or by a
// role they were given, rather than through the notebook.
func (p *Person) Belongs(subnotebookID string) bool {
	return p.subnotebooks[subnotebookID].theirs && p.In(subnotebookID).Valid()
}

// Knows is whether a private subnotebook was there when their subnotebooks were read.
func (p *Person) Knows(subnotebookID string) bool {
	_, ok := p.subnotebooks[subnotebookID]
	return ok && (p.only == nil || p.only[subnotebookID])
}

// Listed calls fn with each subnotebook whose role for them is not simply what
// the notebook makes them.
func (p *Person) Listed(fn func(subnotebookID string, role authz.SubnotebookRole)) {
	for id, b := range p.subnotebooks {
		if p.only == nil || p.only[id] {
			fn(id, b.role)
		}
	}
}
