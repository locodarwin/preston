package access

import (
	"context"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/store"
)

// Meeting is who someone may learn is in a notebook with them.
type Meeting struct {
	me *Person
	// People is every member of the notebook, by user ID.
	People map[string]*Person
	// Subnotebooks are those the one asking is in, and Owners whose every subnotebook
	// of the notebook is.
	Subnotebooks []string
	Owners       map[string]string
	worked       map[work]bool
}

// work is someone's having done something that whoever sees it sees their name
// on: in a subnotebook, in the Unfiled of the person named in unfiled, or with
// neither in what is the notebook's own.
type work struct {
	subnotebook, unfiled, user string
}

// Meet reads who a member of a notebook may learn of. Nobody, for someone who
// is not in it.
func Meet(ctx context.Context, q store.Queries, notebookID, userID string) (*Meeting, error) {
	everyone, err := Everyone(ctx, q, notebookID)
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
	subnotebooks, err := q.ListSubnotebooks(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	for _, b := range subnotebooks {
		if b.SortKey == "" {
			continue // gone, but for a picture
		}
		m.Owners[b.ID] = b.OwnerID.String
		if m.me.In(b.ID).Valid() {
			m.Subnotebooks = append(m.Subnotebooks, b.ID)
		}
	}
	if m.me.Notebook != authz.Guest {
		return m, nil
	}
	return m, m.ReadWork(ctx, q, notebookID)
}

// ReadWork reads who has worked on what in the notebook, which In and Hidden
// ask about a guest's subnotebooks, and Knows about anyone.
func (m *Meeting) ReadWork(ctx context.Context, q store.Queries, notebookID string) error {
	workers, err := q.ListWorkers(ctx, notebookID)
	if err != nil {
		return err
	}
	for _, w := range workers {
		if w.UnfiledBy != "" && w.UnfiledBy != m.me.UserID {
			continue // nobody else is to know that it is there
		}
		m.worked[work{w.SubnotebookID, w.UnfiledBy, w.UserID}] = true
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
		case w.subnotebook != "":
			if m.me.Level(w.subnotebook) >= authz.See {
				return true
			}
		case authz.Can(m.me.Notebook, authz.EditContent):
			return true
		}
	}
	return false
}

// WhoMeets lists the others in a notebook who may learn that someone is in it:
// its members, and those guests with a subnotebook in common.
func WhoMeets(ctx context.Context, q store.Queries, notebookID, userID string) ([]string, error) {
	everyone, err := q.ListMemberRoles(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, p := range everyone {
		if p.UserID == userID {
			continue
		}
		if authz.Role(p.Role) == authz.Guest {
			seen, err := Meet(ctx, q, notebookID, p.UserID)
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

// Worked is whether someone has worked on a subnotebook, once ReadWork has read
// it.
func (m *Meeting) Worked(subnotebookID, userID string) bool {
	for w := range m.worked {
		if w.user == userID && w.subnotebook == subnotebookID {
			return true
		}
	}
	return false
}

// In is whether the one asking may learn that someone is in a subnotebook. To a
// guest, a member of the notebook who could open the subnotebook but never did
// anything in what the guest sees of it is not in it: that they are in the
// notebook is not a guest's to know.
func (m *Meeting) In(subnotebookID string, them *Person) bool {
	mine := m.me.In(subnotebookID)
	if !mine.Meets(them.In(subnotebookID)) {
		return false
	}
	if m.me.Notebook != authz.Guest || them.Belongs(subnotebookID) {
		return true
	}
	return m.worked[work{subnotebook: subnotebookID, user: them.UserID}]
}

// Hidden is whether someone in the notebook may not be named to the one
// asking: a guest is told of the people of their own subnotebooks, and of whoever
// wrote on what is in their own Unfiled. Someone who has left the notebook is
// named where they did something.
func (m *Meeting) Hidden(userID string) bool {
	them := m.People[userID]
	if m.me.Notebook != authz.Guest || them == nil || userID == m.me.UserID {
		return false
	}
	if m.worked[work{unfiled: m.me.UserID, user: userID}] {
		return false
	}
	for _, subnotebook := range m.Subnotebooks {
		if m.In(subnotebook, them) {
			return false
		}
	}
	return true
}
