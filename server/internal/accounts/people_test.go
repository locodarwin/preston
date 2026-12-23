package accounts_test

import (
	"context"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
)

// Who a guest can know of: the members, and the guests they share a subnotebook
// with. Members see everyone, and which subnotebooks each guest is given.
func TestPeople(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		f := newFixture(t, d)
		owner := f.setup(t)
		team, err := f.svc.CreateNotebook(ctx, owner.User.ID, "Team")
		if err != nil {
			t.Fatal(err)
		}
		join := func(email, name string, role authz.Role) string {
			in, _, err := f.svc.AcceptInvite(ctx, f.invite(t, owner.User, team.ID, email, role), nil, name, accounts.Client{})
			if err != nil {
				t.Fatal(err)
			}
			return in.User.ID
		}
		mo := join("mo@example.com", "Mo", authz.Member)
		gus := join("gus@example.com", "Gus", authz.Guest)
		gia := join("gia@example.com", "Gia", authz.Guest)
		gil := join("gil@example.com", "Gil", authz.Guest)
		lone := join("lone@example.com", "Lone", authz.Guest)

		subnotebook := func() string {
			id := uuid.NewString()
			now := store.Now()
			if _, err := d.ExecContext(ctx, rebind(d, "INSERT INTO subnotebooks (id, notebook_id, name, sort_key, owner_id, clocks, created_at, updated_at) VALUES (?, ?, 'P', 'a0', ?, '{}', ?, ?)"),
				id, team.ID, owner.User.ID, now, now); err != nil {
				t.Fatal(err)
			}
			return id
		}
		share := func(p, guest string) {
			if err := f.svc.ShareSubnotebook(ctx, owner.User.ID, team.ID, p, guest, true); err != nil {
				t.Fatal(err)
			}
		}
		both, gusOnly, giaOnly := subnotebook(), subnotebook(), subnotebook()
		share(both, gus)
		share(both, gia)
		share(gusOnly, gus)
		share(giaOnly, gia)
		share(giaOnly, gil)

		names := func(list []accounts.Person) []string {
			out := []string{}
			for _, p := range list {
				out = append(out, p.Name)
			}
			slices.Sort(out)
			return out
		}
		byID := func(list []accounts.Person, id string) accounts.Person {
			for _, p := range list {
				if p.ID == id {
					return p
				}
			}
			t.Fatalf("%s is not listed in %v", id, names(list))
			return accounts.Person{}
		}

		// A member sees everyone, with all of each guest's subnotebooks.
		list, err := f.svc.People(ctx, mo, team.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(list) != 6 {
			t.Fatalf("a member sees %v", names(list))
		}
		if got := byID(list, gia).Subnotebooks; len(got) != 2 || !slices.Contains(got, both) || !slices.Contains(got, giaOnly) {
			t.Fatalf("a member sees Gia's subnotebooks as %v", got)
		}
		if p := byID(list, mo); p.Guest || len(p.Subnotebooks) != 0 {
			t.Fatalf("a member's own row = %+v", p)
		}

		// A guest sees the people of their subnotebooks: the owner, the other guests
		// in them, and not a member who never worked there.
		list, err = f.svc.People(ctx, gus, team.ID)
		if err != nil {
			t.Fatal(err)
		}
		byID(list, owner.User.ID)
		for _, hidden := range []string{mo, gil, lone} {
			if slices.ContainsFunc(list, func(p accounts.Person) bool { return p.ID == hidden }) {
				t.Fatalf("a guest sees someone they share nothing with: %v", names(list))
			}
		}
		// Of another guest, only the subnotebooks they share; of themselves, all.
		if got := byID(list, gia).Subnotebooks; !slices.Equal(got, []string{both}) {
			t.Fatalf("Gus sees Gia's subnotebooks as %v, want only the shared one", got)
		}
		if got := byID(list, gus).Subnotebooks; len(got) != 2 {
			t.Fatalf("Gus sees his own subnotebooks as %v", got)
		}

		// A guest with no subnotebooks sees nobody but themselves.
		list, err = f.svc.People(ctx, lone, team.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(list) != 1 || list[0].ID != lone {
			t.Fatalf("a guest with no subnotebooks sees %v", names(list))
		}

		// The fuller list, with addresses, stays closed to guests.
		if _, err := f.svc.Members(ctx, gus, team.ID); err == nil {
			t.Fatal("a guest listed the members, addresses and all")
		}
		// And nobody outside the notebook gets either.
		outsider, _, err := f.svc.AcceptInvite(ctx, f.invite(t, owner.User, mustNotebook(t, f, owner.User.ID), "out@example.com", authz.Member), nil, "Out", accounts.Client{})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.svc.People(ctx, outsider.User.ID, team.ID); err == nil {
			t.Fatal("someone outside the notebook listed its people")
		}
	})
}

func mustNotebook(t *testing.T, f *fixture, owner string) string {
	t.Helper()
	w, err := f.svc.CreateNotebook(context.Background(), owner, "Other")
	if err != nil {
		t.Fatal(err)
	}
	return w.ID
}
