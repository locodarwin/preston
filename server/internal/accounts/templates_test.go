package accounts_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/pagetemplates"
)

// Every way a library is made gives it the built-in templates, and nothing
// after that does, so one that was deleted stays deleted.
func TestALibraryStartsWithTheTemplatesOnce(t *testing.T) {
	ctx := context.Background()
	rows := func(t *testing.T, d *db.DB, where string, args ...any) int {
		t.Helper()
		var n int
		if err := d.QueryRowContext(ctx, rebind(d, "SELECT COUNT(*) FROM page_templates WHERE "+where), args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	each := func(t *testing.T, d *db.DB) {
		t.Helper()
		libraries, err := d.QueryContext(ctx, "SELECT l.id, COUNT(t.id) FROM libraries l LEFT JOIN page_templates t ON t.library_id = l.id GROUP BY l.id")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = libraries.Close() }()
		for libraries.Next() {
			var id string
			var n int
			if err := libraries.Scan(&id, &n); err != nil {
				t.Fatal(err)
			}
			if n != len(pagetemplates.BuiltIn) {
				t.Errorf("a library has %d templates, want %d", n, len(pagetemplates.BuiltIn))
			}
		}
		if err := libraries.Err(); err != nil {
			t.Fatal(err)
		}
	}
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		f := newFixture(t, d)
		owner := f.setup(t)
		each(t, d)
		team, err := f.svc.CreateLibrary(ctx, owner.User.ID, "Team")
		if err != nil {
			t.Fatal(err)
		}
		f.join(t, owner.User, team.ID, "dana@example.com", "Dana", authz.Member)
		each(t, d)
		if rows(t, d, "library_id = ?", team.ID) != 6 || rows(t, d, "id = ? AND name = 'Character' AND recognized", pagetemplates.ID(team.ID, "character")) != 1 {
			t.Error("not the six")
		}
		if n := rows(t, d, "library_id = ? AND recognized", team.ID); n != 4 {
			t.Errorf("%d are recognized, want 4", n)
		}
		if _, err := d.ExecContext(ctx, rebind(d, "DELETE FROM page_templates WHERE id = ?"), pagetemplates.ID(team.ID, "event")); err != nil {
			t.Fatal(err)
		}
		f.join(t, owner.User, team.ID, "eve@example.com", "Eve", authz.Guest)
		f.signIn(t, "dana@example.com", accounts.Client{})
		if n := rows(t, d, "library_id = ?", team.ID); n != 5 {
			t.Errorf("%d templates after one was deleted", n)
		}
	})
	t.Run("desktop", func(t *testing.T) {
		dbtest.Each(t, func(t *testing.T, d *db.DB) {
			f := newFixture(t, d)
			for range 2 { // each start of the app
				if err := f.svc.EnsureLocalOwner(ctx); err != nil {
					t.Fatal(err)
				}
			}
			if rows(t, d, "1 = 1") != 6 {
				t.Errorf("%d templates", rows(t, d, "1 = 1"))
			}
			each(t, d)
		})
	})
}
