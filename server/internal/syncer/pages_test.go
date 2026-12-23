package syncer_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func TestPagesKeepTheirShape(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		h, next := hlcAt(now, "a"), hlcAt(now.Add(time.Second), "a")
		project := w.project("House")
		a, b, c := uuid.NewString(), uuid.NewString(), uuid.NewString()

		// The top of a project is a list.
		wantStatus(t, w.push("owner", op("page", a, h, newPage(project, nil, "Paint")))[0], "applied")
		wantStatus(t, w.push("owner", op("page", c, h, newPage(project, nil, "Floors")))[0], "applied")
		wantStatus(t, w.push("owner", op("page", b, h, newPage(project, a, "Colors")))[0], "applied")
		// None goes inside itself.
		wantStatus(t, w.push("owner", op("page", a, next, map[string]any{"parent_id": b}))[0], "rejected")
		wantStatus(t, w.push("owner", op("page", a, next, map[string]any{"parent_id": a}))[0], "rejected")
		// One moves to another parent, to the top, and to the trash.
		wantStatus(t, w.push("owner", op("page", b, next, map[string]any{"parent_id": c}))[0], "applied")
		wantStatus(t, w.push("owner", op("page", b, hlcAt(now.Add(2*time.Second), "a"), map[string]any{"parent_id": nil}))[0], "applied")
		wantStatus(t, w.push("owner", op("page", b, hlcAt(now.Add(2*time.Second), "a"), map[string]any{"deleted_at": now}))[0], "applied")
		// One that says nothing of a place is in its maker's Unfiled, and one
		// that doesn't say who made it isn't made.
		lost := uuid.NewString()
		wantStatus(t, w.push("owner", op("page", lost, h, map[string]any{"title": "Lost", "sort_key": "a0", "created_by": w.users["owner"]}))[0], "applied")
		if got := w.rowFields("page", lost); got["unfiled_by"] != w.users["owner"] || got["project_id"] != nil {
			t.Errorf("a page with no place: %v", got)
		}
		wantStatus(t, w.push("owner", op("page", uuid.NewString(), h, map[string]any{"title": "Lost", "sort_key": "a0"}))[0], "rejected")
		wantRefused(t, "a page made in another's name", w.push("owner", op("page", uuid.NewString(), h, map[string]any{"title": "Lost", "sort_key": "a0", "created_by": w.users["member"]}))[0], "")
	})
}

func TestAPagesBodyIsALiveDocument(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		project := w.project("House")
		main := topPage(project)
		w.push("owner", op("page", main, hlcAt(now, "a"), newPage(project, nil, "")))
		u := edit(t, 60, "## Hallway\n\nPale Oak, eggshell.")
		wantStatus(t, w.push("owner", op("page_update", uuid.NewString(), hlcAt(now, "a"), map[string]any{"page_id": main, "data": encode(u), "deleted_at": nil}))[0], "applied")
		if body := w.rowFields("page", main)["body"]; body != "## Hallway\n\nPale Oak, eggshell." {
			t.Fatalf("body = %v", body)
		}
		// A body written through REST becomes a row of the document.
		w.mustWrite("owner", syncer.Write{Entity: "page", ID: main, Mode: syncer.Update, Fields: fields(map[string]any{"body": "## Hallway\n\nRepose Gray."})})
		if n := w.count("page_updates", "page_id = ?", main); n != 2 {
			t.Fatalf("%d rows", n)
		}
		// Presence goes by who may see the page.
		_, seen, err := w.svc.SeesDoc(context.Background(), w.users["member"], w.ws, "page:"+main)
		if err != nil || !seen {
			t.Fatalf("a member cannot see the page: %v", err)
		}
	})
}

func TestGuestsSeeThePagesOfTheirProjectsOnly(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		h := hlcAt(now, "a")
		shared := w.project("Shared")
		hidden := w.project("Hidden")
		w.share(shared, true)
		for _, p := range []string{shared, hidden} {
			w.push("owner", op("page", topPage(p), h, newPage(p, nil, "")))
		}
		home := topPage(w.ws)
		w.all("owner", op("page", home, h, newPage(nil, nil, "")))
		snap, err := w.svc.Bootstrap(context.Background(), w.users["guest"], w.ws)
		must(t, err)
		var pages []string
		for _, r := range snap.Rows {
			if r.Entity == "page" {
				pages = append(pages, r.ID)
			}
		}
		if len(pages) != 1 || pages[0] != topPage(shared) {
			t.Fatalf("the guest sees pages %v", pages)
		}
		// The guest writes in the shared project's pages, and what they write for another is their own.
		wantStatus(t, w.push("guest", op("page", uuid.NewString(), h, newPage(shared, topPage(shared), "Mine")))[0], "applied")
		if got := w.takes("guest", op("page", uuid.NewString(), h, newPage(hidden, topPage(hidden), "Sneaky"))); got["project_id"] != nil || got["unfiled_by"] != w.users["guest"] {
			t.Errorf("a guest's page for a hidden project is in %v", got)
		}
		if _, seen, _ := w.svc.SeesDoc(context.Background(), w.users["guest"], w.ws, "page:"+home); seen {
			t.Fatal("the guest can open a page of the owner's own")
		}
	})
}

func TestDeletedPagesAreInTheTrash(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		project := w.project("House")
		main := topPage(project)
		a := uuid.NewString()
		w.push("owner", op("page", main, hlcAt(now, "a"), newPage(project, nil, "")), op("page", a, hlcAt(now, "a"), newPage(project, main, "Old plans")))
		w.push("owner", op("page", a, hlcAt(now.Add(time.Second), "a"), map[string]any{"deleted_at": now}))
		trash, err := w.svc.Trash(context.Background(), w.users["owner"], w.ws)
		must(t, err)
		found := false
		for _, r := range trash {
			found = found || (r.Entity == "page" && r.ID == a)
		}
		if !found {
			t.Fatal("the deleted page is not in the trash")
		}
	})
}
