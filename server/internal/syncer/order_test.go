package syncer_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Pinning a note or putting it away is no change to what it says: a locked note takes it, and
// it is not told as someone's change. An icon is part of the note.
func TestPinAndArchiveBesideTheNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		sub, id := w.membersSubnotebook(), uuid.NewString()
		w.all("owner", op("note", id, later(1), newNote(sub, nil, "Rules")))
		w.all("owner", op("note", id, later(2), map[string]any{"locked_by": w.users["owner"]}))
		w.all("member", op("note", id, later(3), map[string]any{"pinned_at": time.Now(), "archived_at": time.Now()}))
		row := w.rowFields("note", id)
		if row["pinned_at"] == nil || row["archived_at"] == nil || row["changed_by"] != w.users["owner"] {
			t.Errorf("after pinning a locked note: %v", row)
		}
		if res := w.push("member", op("note", id, later(4), map[string]any{"icon": "house"}))[0]; res.Status != "rejected" || res.Code != syncer.LockedCode {
			t.Errorf("an icon on a locked note: %+v", res)
		}
	})
}

func TestIcons(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		sub, at := w.membersSubnotebook(), 1
		try := func(fields map[string]any) string {
			at++
			return w.push("owner", op("subnotebook", sub, later(at), fields))[0].Status
		}
		for _, icon := range []string{"", "house", "map-pin", "🏠", "👩‍🌾", "🇳🇱", "1️⃣", "❤️"} {
			if got := try(map[string]any{"icon": icon}); got != "applied" {
				t.Errorf("icon %q: %s", icon, got)
			}
		}
		for _, icon := range []string{"House", "a b", "<b>", "é", "🏠 🏠", "x\"y"} {
			if got := try(map[string]any{"icon": icon}); got != "rejected" {
				t.Errorf("icon %q: %s", icon, got)
			}
		}
		for _, by := range []string{"name", "changed", "made", "hand"} {
			if got := try(map[string]any{"sort_by": by}); got != "applied" {
				t.Errorf("sort_by %q: %s", by, got)
			}
		}
		if got := try(map[string]any{"sort_by": "size"}); got != "rejected" {
			t.Errorf("sorted by size: %s", got)
		}
	})
}

// A favorite is one person's own, of one thing, and the same row from each of their devices.
func TestFavorites(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		me, sub := w.users["member"], w.membersSubnotebook()
		of := func(note, subnotebook any) map[string]any {
			return map[string]any{"user_id": me, "note_id": note, "subnotebook_id": subnotebook, "sort_key": "a0", "deleted_at": nil}
		}
		id := syncer.FavoriteID(w.ws, me, sub)
		w.all("member", op("favorite", id, later(1), of(nil, sub)))
		w.all("member", op("favorite", id, later(2), map[string]any{"deleted_at": time.Now()}), op("favorite", id, later(3), of(nil, sub)))
		if row := w.sees("member")[id]; row["subnotebook_id"] != sub || row["deleted_at"] != nil {
			t.Errorf("the favorite is %v", row)
		}
		snap, err := w.svc.Bootstrap(t.Context(), w.users["owner"], w.ws)
		must(t, err)
		for _, r := range snap.Rows {
			if r.Entity == "favorite" {
				t.Errorf("the owner sees %v", r)
			}
		}
		for name, bad := range map[string]syncer.Op{
			"both":            op("favorite", syncer.FavoriteID(w.ws, me, sub+sub), later(4), of(sub, sub)),
			"neither":         op("favorite", uuid.NewString(), later(4), of(nil, nil)),
			"another ID":      op("favorite", uuid.NewString(), later(4), of(uuid.NewString(), nil)),
			"someone else's ": op("favorite", syncer.FavoriteID(w.ws, w.users["owner"], sub), later(4), map[string]any{"user_id": w.users["owner"], "subnotebook_id": sub, "sort_key": "a0"}),
		} {
			if res := w.push("member", bad)[0]; res.Status != "rejected" {
				t.Errorf("%s: %+v", name, res)
			}
		}
	})
}
