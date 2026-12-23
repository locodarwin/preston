package syncer_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// IDs are one space for every library, and some are worked out from
// others. Someone who knows a library's IDs (a guest, someone who left)
// cannot take those of its rows to come in a library of their own, which
// would keep the real rows from ever being made: a page's field, a file on a
// page, a word in a list.
func TestWorkedOutIDsCannotBeTakenFromElsewhere(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		victim, attacker := newWorld(t, d), newWorld(t, d)
		project, mine := victim.project("Garden"), attacker.project("Mine")
		main := topPage(project)
		home := syncer.PageFieldID(main, "home")
		word := syncer.WordID(victim.ws, project, "Thaw")
		file := func(w *world, key string) string {
			t.Helper()
			up, err := w.svc.CreateFile(ctx, w.users["owner"], w.ws, syncer.NewFile{Name: key + ".pdf", Mime: "application/pdf", StorageKey: key, Size: 1}, syncer.Limits{})
			must(t, err)
			return up.File.ID
		}
		wantStatus(t, attacker.push("owner", op("page", topPage(mine), later(3), newPage(mine, nil, "")))[0], "applied")
		plan := file(victim, "plan")
		pair := syncer.PairID(main, plan)

		taking := map[string]syncer.Op{
			"a field's ID":                  op("page_field", home, later(4), fieldOn(topPage(mine), "home", "Home", "short_text", "")),
			"a field's ID, for real":        op("page_field", home, later(4), fieldOn(main, "home", "Home", "short_text", "")),
			"a field's ID as a page":        op("page", home, later(4), newPage(mine, nil, "Squat")),
			"a field's ID as a project":     op("project", home, later(4), newProject("Squat")),
			"a word":                        op("dictionary_word", word, later(4), map[string]any{"word": "Thaw", "project_id": mine}),
			"a word's ID as a template":     op("page_template", word, later(4), map[string]any{"name": "Squat", "sort_key": "a0"}),
			"a word's ID as a page's field": op("page_field", word, later(4), map[string]any{"page_id": topPage(mine), "name": "Home", "kind": "link", "sort_key": "a0"}),
			"a pair's ID as a page":         op("page", pair, later(4), newPage(mine, nil, "Squat")),
			"a pair's ID as a folder":       op("folder", pair, later(4), attacker.newFolder("owner", mine, "Squat")),
		}
		for what, o := range taking {
			if res := attacker.push("owner", o)[0]; res.Status != "rejected" {
				t.Errorf("taking %s from another library: %s", what, res.Status)
			}
		}
		// Nor through REST, which lets a caller choose an ID.
		for what, wr := range map[string]syncer.Write{
			"a field's ID": {Entity: "page", ID: home, Mode: syncer.Create, Fields: fields(map[string]any{"project_id": mine})},
			"a pair's ID":  {Entity: "page", ID: pair, Mode: syncer.Create, Fields: fields(map[string]any{"project_id": mine})},
		} {
			_, _, err := attacker.write("owner", wr)
			if apperr.KindOf(err) != apperr.Invalid {
				t.Errorf("taking %s through REST: %v", what, err)
			}
		}
		// A page of the attacker's own whose XOR with a file of theirs is the
		// victim's pair, as pair IDs once were elsewhere: their pair's row is
		// another row.
		ownMain, ownFile := topPage(mine), file(attacker, "own")
		wantStatus(t, attacker.push("owner", op("page_file", pair, later(5), map[string]any{"page_id": ownMain, "file_id": ownFile, "added_by": attacker.users["owner"]}))[0], "rejected")

		// The victim makes every one of them.
		for _, m := range []struct {
			what string
			op   syncer.Op
		}{
			{"a word", op("dictionary_word", word, later(7), map[string]any{"word": "Thaw", "project_id": project})},
			{"a page", op("page", main, later(7), newPage(project, nil, "Garden"))},
			{"its field", op("page_field", home, later(8), fieldOn(main, "home", "Home", "short_text", "Here"))},
			{"a file on the page", op("page_file", pair, later(8), map[string]any{"page_id": main, "file_id": plan, "added_by": victim.users["owner"]})},
		} {
			if res := victim.push("owner", m.op)[0]; res.Status != "applied" {
				t.Errorf("making %s: %s (%s)", m.what, res.Status, res.Message)
			}
		}
	})
}

// Rows made through REST with an Idempotency-Key have hashed IDs, which
// are theirs: they are changed, linked to and put in one another like any.
func TestRowsMadeThroughRESTHaveIDsOfTheirOwn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		create := func(entity, key string, values map[string]any) string {
			t.Helper()
			id := w.mustWrite("owner", syncer.Write{Entity: entity, Mode: syncer.Create, Key: key, Fields: fields(values)}).ID
			if !ids.IsHashed(id) {
				t.Fatalf("the %s made through REST has ID %s, not a hashed one", entity, id)
			}
			return id
		}
		project := create("project", "b", map[string]any{"name": "Garden"})
		above := create("page", "c", map[string]any{"project_id": project, "title": "One"})
		below := create("page", "d", map[string]any{"project_id": project, "parent_id": above, "body": "After [One](/?page=" + above + ")."})
		wantStatus(t, w.push("member", op("page", above, later(5), map[string]any{"title": "Seeds"}))[0], "applied")
		if got := w.rowFields("page", below); got["parent_id"] != above || got["body"] != "After [Seeds](/?page="+above+")." {
			t.Fatalf("the page below: %v", got)
		}
	})
}
