package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// fields turns plain values into a write's fields.
func fields(values map[string]any) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	for k, v := range values {
		raw, _ := json.Marshal(v)
		out[k] = raw
	}
	return out
}

func (w *world) write(role string, wr syncer.Write) (*syncer.Record, bool, error) {
	return w.svc.Write(context.Background(), w.users[role], w.ws, wr)
}

func (w *world) mustWrite(role string, wr syncer.Write) *syncer.Record {
	w.t.Helper()
	rec, _, err := w.write(role, wr)
	must(w.t, err)
	return rec
}

func wantKind(t *testing.T, err error, kind apperr.Kind) {
	t.Helper()
	if apperr.KindOf(err) != kind {
		t.Fatalf("error = %v (kind %d), want kind %d", err, apperr.KindOf(err), kind)
	}
}

// count counts a table's rows that a WHERE clause picks.
func (w *world) count(table, where string, args ...any) int {
	w.t.Helper()
	d := w.st.DB()
	var n int
	must(w.t, d.QueryRowContext(context.Background(), rebind(d, "SELECT COUNT(*) FROM "+table+" WHERE "+where), args...).Scan(&n))
	return n
}

// note makes a note at the top of a subnotebook through REST.
func (w *world) note(subnotebook, title string) *syncer.Record {
	w.t.Helper()
	return w.mustWrite("owner", syncer.Write{Entity: "note", Mode: syncer.Create,
		Fields: fields(map[string]any{"subnotebook_id": subnotebook, "title": title})})
}

// file uploads a file to Notebook Files.
func (w *world) file(name string) string {
	w.t.Helper()
	up, err := w.svc.CreateFile(context.Background(), w.users["owner"], w.ws,
		syncer.NewFile{Name: name, Mime: "application/pdf", StorageKey: uuid.NewString(), Size: 1}, syncer.Limits{})
	must(w.t, err)
	return up.File.ID
}

// mainNote makes the note topNote names through REST.
func (w *world) mainNote(subnotebook string) string {
	w.t.Helper()
	return w.mustWrite("owner", syncer.Write{Entity: "note", ID: topNote(subnotebook), Mode: syncer.Create,
		Fields: fields(map[string]any{"subnotebook_id": subnotebook})}).ID
}

func TestRESTStampObservesTheFieldsItWrites(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		subnotebook := w.subnotebook("Garden")
		now := time.Now().UTC().Truncate(time.Millisecond)
		w.svc.SetNow(func() time.Time { return now })
		note := w.note(subnotebook, "Seeds")
		// A device 50 seconds ahead writes the title.
		ahead := hlcAt(now.Add(50*time.Second), "fast")
		wantStatus(t, w.push("owner", op("note", note.ID, ahead, map[string]any{"title": "From the future"}))[0], "applied")

		rec := w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Mine"})})
		if rec.Fields["title"] != "Mine" || rec.Clocks["title"] <= ahead || !strings.Contains(rec.Clocks["title"], "-api") {
			t.Fatalf("after a REST write over a clock ahead: title %v at %s, the device's was %s", rec.Fields["title"], rec.Clocks["title"], ahead)
		}
		// Another field of the row is stamped now, not after the skewed one.
		rec = w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, Fields: fields(map[string]any{"aliases": []any{"Tomatoes"}})})
		if want := fmt.Sprintf("%013d-", now.UnixMilli()); !strings.HasPrefix(rec.Clocks["aliases"], want) {
			t.Fatalf("the aliases stamped %s, want the millisecond %s", rec.Clocks["aliases"], want)
		}

		// Two writes to one field in the same millisecond both apply, in order.
		first := w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, Fields: fields(map[string]any{"title": "One"})})
		second := w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Two"})})
		if second.Fields["title"] != "Two" || second.Clocks["title"] <= first.Clocks["title"] {
			t.Fatalf("same-millisecond writes: %v at %s after %s", second.Fields["title"], second.Clocks["title"], first.Clocks["title"])
		}
	})
}

func TestStampAfter(t *testing.T) {
	now := time.UnixMilli(1793237400000)
	cases := []struct {
		clocks map[string]string
		fields []string
		want   string
	}{
		{nil, []string{"title"}, "1793237400000-0000-api"},
		{map[string]string{"title": "1793237399000-0005-x"}, []string{"title"}, "1793237400000-0000-api"},
		{map[string]string{"title": "1793237400000-0000-x"}, []string{"title"}, "1793237400000-0001-api"},
		{map[string]string{"title": "1793237450000-0003-x", "notes": "1793237460000-0000-y"}, []string{"title"}, "1793237450000-0004-api"},
		{map[string]string{"title": "1793237450000-ffff-x"}, []string{"title"}, "1793237450001-0000-api"},
		{map[string]string{"title": "1793237450000-0003-x", "notes": "1793237450000-0007-y"}, []string{"title", "notes"}, "1793237450000-0008-api"},
	}
	for _, c := range cases {
		if got := syncer.StampAfter(now, c.clocks, c.fields); got != c.want {
			t.Errorf("stampAfter(%v, %v) = %s, want %s", c.clocks, c.fields, got, c.want)
		}
	}
}

func TestRESTIfMatch(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.note(w.subnotebook("Garden"), "Seeds")
		etag := syncer.ETag(note.Clocks)
		changed := w.mustWrite("member", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, IfMatch: etag, Fields: fields(map[string]any{"title": "More seeds"})})
		if syncer.ETag(changed.Clocks) == etag {
			t.Fatal("the ETag stayed the same after a change")
		}
		logged := w.count("change_log", "notebook_id = ?", w.ws)
		_, _, err := w.write("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, IfMatch: etag, Fields: fields(map[string]any{"title": "Stale"})})
		wantKind(t, err, apperr.PreconditionFailed)
		_, _, err = w.write("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Delete, IfMatch: etag})
		wantKind(t, err, apperr.PreconditionFailed)
		if n := w.count("change_log", "notebook_id = ?", w.ws); n != logged {
			t.Fatalf("a refused write logged %d changes", n-logged)
		}

		// Writes with the same version at once: exactly one wins. On
		// Postgres this needs the row lock; SQLite's writes take turns.
		for round := range 5 {
			current, err := w.svc.Get(context.Background(), w.users["owner"], w.ws, "note", note.ID)
			must(t, err)
			etag := syncer.ETag(current.Clocks)
			var wg sync.WaitGroup
			errs := make([]error, 8)
			for i := range errs {
				wg.Go(func() {
					_, _, errs[i] = w.write("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, IfMatch: etag,
						Fields: fields(map[string]any{"title": fmt.Sprintf("Racer %d.%d", round, i)})})
				})
			}
			wg.Wait()
			won := 0
			for _, err := range errs {
				if err == nil {
					won++
				} else {
					wantKind(t, err, apperr.PreconditionFailed)
				}
			}
			if won != 1 {
				t.Fatalf("round %d: %d of %d racing writes with the same If-Match went through, want 1", round, won, len(errs))
			}
		}
	})
}

func TestRESTIdempotencyKey(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("Garden")
		create := syncer.Write{Entity: "note", Mode: syncer.Create, Key: "retry-me",
			Fields: fields(map[string]any{"title": "Plant", "subnotebook_id": p})}
		first, created, err := w.write("owner", create)
		must(t, err)
		again, createdAgain, err := w.write("owner", create)
		must(t, err)
		if !created || createdAgain || again.ID != first.ID {
			t.Fatalf("retry: created %v then %v, IDs %s and %s", created, createdAgain, first.ID, again.ID)
		}
		if n := w.count("change_log", "entity_id = ?", first.ID); n != 1 {
			t.Fatalf("a retried create logged %d changes", n)
		}
		// The same key from someone else is their own.
		theirs, created, err := w.write("member", create)
		must(t, err)
		if !created || theirs.ID == first.ID {
			t.Fatalf("another user's key made %v, row %s (mine %s)", created, theirs.ID, first.ID)
		}
	})
}

func TestRESTCreates(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		p := w.subnotebook("Garden")
		note := w.note(p, "Plant")

		// The log entry of a create holds every field, defaults and all.
		changes, err := w.svc.Pull(ctx, w.users["owner"], w.ws, 0)
		must(t, err)
		var logged *syncer.Change
		for i, c := range changes.Changes {
			if c.ID == note.ID {
				logged = &changes.Changes[i]
			}
		}
		if want := len(describe(t, "note").Fields); logged == nil || len(logged.Fields) != want {
			t.Fatalf("the create's log entry = %v, want all %d fields", logged, want)
		}
		if logged.Fields["created_by"] != w.users["owner"] || logged.Fields["unfiled_by"] != nil || logged.Fields["body"] != "" || logged.Fields["sort_key"] != "a0" {
			t.Fatalf("filled fields = %v", logged.Fields)
		}
		// So does a subnotebook's: only a name is asked for.
		made := w.mustWrite("owner", syncer.Write{Entity: "subnotebook", Mode: syncer.Create, Fields: fields(map[string]any{"name": "Beds"})})
		if made.Fields["color"] != "blue" || made.Fields["language"] != "en-US" || made.Fields["archived_at"] != nil || made.Fields["sort_key"] != "a1" {
			t.Fatalf("a subnotebook's filled fields = %v", made.Fields)
		}
		_, _, err = w.write("owner", syncer.Write{Entity: "subnotebook", Mode: syncer.Create, Fields: fields(map[string]any{"color": "red"})})
		wantKind(t, err, apperr.Invalid)

		// Racing creates of one ID: one makes it, the rest are told it is
		// taken (on Postgres, some by the unique key).
		racing := uuid.NewString()
		errs := make([]error, 8)
		var wg sync.WaitGroup
		for i := range errs {
			wg.Go(func() {
				_, _, errs[i] = w.write("owner", syncer.Write{Entity: "note", ID: racing, Mode: syncer.Create,
					Fields: fields(map[string]any{"title": "Race", "subnotebook_id": p})})
			})
		}
		wg.Wait()
		won := 0
		for _, err := range errs {
			if err == nil {
				won++
			} else {
				wantKind(t, err, apperr.Conflict)
			}
		}
		if won != 1 {
			t.Fatalf("%d racing creates of one ID went through", won)
		}

		// Taken IDs and bad pairs.
		_, _, err = w.write("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Create,
			Fields: fields(map[string]any{"title": "Again", "subnotebook_id": p})})
		wantKind(t, err, apperr.Conflict)
		noteID, file := w.mainNote(p), w.file("plan.pdf")
		_, _, err = w.write("owner", syncer.Write{Entity: "note_file", ID: uuid.NewString(), Mode: syncer.Upsert,
			Fields: fields(map[string]any{"note_id": noteID, "file_id": file})})
		wantKind(t, err, apperr.Invalid)

		// Adding a pair twice is the same row, brought back if deleted, and
		// still added by whoever added it first.
		pair := syncer.Write{Entity: "note_file", Mode: syncer.Upsert, Fields: fields(map[string]any{"note_id": noteID, "file_id": file})}
		rec, created, err := w.write("owner", pair)
		must(t, err)
		if !created || rec.ID != syncer.PairID(noteID, file) || rec.Fields["added_by"] != w.users["owner"] {
			t.Fatalf("pair created %v with ID %s: %v", created, rec.ID, rec.Fields)
		}
		w.mustWrite("owner", syncer.Write{Entity: "note_file", ID: rec.ID, Mode: syncer.Delete})
		rec, created, err = w.write("member", pair)
		must(t, err)
		if created || rec.Fields["deleted_at"] != nil || rec.Fields["added_by"] != w.users["owner"] {
			t.Fatalf("adding a deleted pair again: created %v, %v", created, rec.Fields)
		}

		// An unchanged write is the newest word on its fields, but no news
		// for the note's history.
		history := w.count("note_versions", "note_id = ?", note.ID)
		same := w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Plant", "body": ""})})
		if same.Clocks["title"] <= note.Clocks["title"] || w.count("note_versions", "note_id = ?", note.ID) != history {
			t.Fatalf("an unchanged write: title clock %s from %s, %d history entries from %d",
				same.Clocks["title"], note.Clocks["title"], w.count("note_versions", "note_id = ?", note.ID), history)
		}
		// Deleting twice keeps the first time.
		deleted := w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Delete})
		history = w.count("note_versions", "note_id = ?", note.ID)
		again := w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Delete})
		if again.Fields["deleted_at"] != deleted.Fields["deleted_at"] || again.Clocks["deleted_at"] <= deleted.Clocks["deleted_at"] ||
			w.count("note_versions", "note_id = ?", note.ID) != history {
			t.Fatalf("deleting a deleted note: %v at %s, was %v at %s", again.Fields["deleted_at"], again.Clocks["deleted_at"], deleted.Fields["deleted_at"], deleted.Clocks["deleted_at"])
		}
	})
}

// A REST write that leaves a value as it is still wins over an older edit
// a device made offline, which arrives after it: for a field, for a
// delete of what is deleted, and for adding a pair that is there.
func TestRESTUnchangedWritesStillWin(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("Garden")
		now := time.Now().UTC().Truncate(time.Millisecond)
		at := func(offset time.Duration) { w.svc.SetNow(func() time.Time { return now.Add(offset) }) }
		at(0)
		note, other := w.note(p, "A"), w.note(p, "Gone")
		noteID, file := w.mainNote(p), w.file("plan.pdf")
		add := syncer.Write{Entity: "note_file", Mode: syncer.Upsert, Fields: fields(map[string]any{"note_id": noteID, "file_id": file})}
		pair := w.mustWrite("owner", add)
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: other.ID, Mode: syncer.Delete})

		// Offline at +1s, a phone renames the note, restores the deleted
		// one and takes the file off the note.
		offline := []syncer.Op{
			op("note", note.ID, hlcAt(now.Add(time.Second), "phone"), map[string]any{"title": "B"}),
			op("note", other.ID, hlcAt(now.Add(time.Second), "phone"), map[string]any{"deleted_at": nil}),
			op("note_file", pair.ID, hlcAt(now.Add(time.Second), "phone"), map[string]any{"deleted_at": now.Add(time.Second).Format(time.RFC3339Nano)}),
		}
		// At +5s a script says the same as the server holds.
		at(5 * time.Second)
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: note.ID, Mode: syncer.Update, Fields: fields(map[string]any{"title": "A"})})
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: other.ID, Mode: syncer.Delete})
		w.mustWrite("owner", add)
		// Then the phone comes back.
		for _, r := range w.push("member", offline...) {
			wantStatus(t, r, "applied")
		}
		ctx := context.Background()
		got, err := w.svc.Get(ctx, w.users["owner"], w.ws, "note", note.ID)
		must(t, err)
		gone, err := w.svc.Get(ctx, w.users["owner"], w.ws, "note", other.ID)
		must(t, err)
		added, err := w.svc.Get(ctx, w.users["owner"], w.ws, "note_file", pair.ID)
		must(t, err)
		if got.Fields["title"] != "A" || gone.Fields["deleted_at"] == nil || added.Fields["deleted_at"] != nil {
			t.Fatalf("an older offline edit undid the script's: title %v, deleted %v, file taken off %v",
				got.Fields["title"], gone.Fields["deleted_at"], added.Fields["deleted_at"])
		}
	})
}

func TestRESTRetryAfterLosingSight(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("Shared")
		w.share(p, true)
		create := syncer.Write{Entity: "note", Mode: syncer.Create, Key: "k1",
			Fields: fields(map[string]any{"title": "Mine", "subnotebook_id": p})}
		made := w.mustWrite("guest", create)
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: made.ID, Mode: syncer.Update, Fields: fields(map[string]any{"body": "Private now"})})
		w.share(p, false)
		_, _, err := w.write("guest", create)
		wantKind(t, err, apperr.NotFound)
	})
}

func TestRESTSelfFieldsNameOnlyTheCaller(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.mainNote(w.subnotebook("Garden"))
		added, quiet := w.file("added.pdf"), w.file("quiet.pdf")
		w.mustWrite("owner", syncer.Write{Entity: "note_file", Mode: syncer.Upsert, Fields: fields(map[string]any{"note_id": note, "file_id": added})})
		// Whether or not the file is on the note, the answer is the same.
		for _, id := range []string{added, quiet} {
			_, _, err := w.write("member", syncer.Write{Entity: "note_file", Mode: syncer.Upsert,
				Fields: fields(map[string]any{"note_id": note, "file_id": id, "added_by": w.users["owner"]})})
			wantKind(t, err, apperr.Forbidden)
		}
		_, _, err := w.write("member", syncer.Write{Entity: "note_thread", Mode: syncer.Create,
			Fields: fields(map[string]any{"note_id": note, "quote": "", "created_by": w.users["owner"]})})
		wantKind(t, err, apperr.Forbidden)
		// Left out, it is the caller.
		thread := w.mustWrite("member", syncer.Write{Entity: "note_thread", Mode: syncer.Create, Fields: fields(map[string]any{"note_id": note, "quote": ""})})
		if thread.Fields["created_by"] != w.users["member"] {
			t.Fatalf("a thread by %v", thread.Fields["created_by"])
		}
	})
}

func TestRESTPairUpsertRace(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		noteID, file := w.mainNote(w.subnotebook("Garden")), w.file("plan.pdf")
		errs := make([]error, 8)
		made := make([]bool, 8)
		var wg sync.WaitGroup
		for i := range errs {
			wg.Go(func() {
				_, made[i], errs[i] = w.write("owner", syncer.Write{Entity: "note_file", Mode: syncer.Upsert,
					Fields: fields(map[string]any{"note_id": noteID, "file_id": file})})
			})
		}
		wg.Wait()
		n := 0
		for i, err := range errs {
			must(t, err)
			if made[i] {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("%d of 8 racing adds of one pair made it", n)
		}
	})
}

func TestRESTCommentEdits(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.mainNote(w.subnotebook("Garden"))
		thread := w.mustWrite("owner", syncer.Write{Entity: "note_thread", Mode: syncer.Create, Fields: fields(map[string]any{"note_id": note, "quote": ""})})
		c := w.mustWrite("owner", syncer.Write{Entity: "note_comment", Mode: syncer.Create, Fields: fields(map[string]any{"note_id": note, "thread_id": thread.ID, "body": "Hi"})})
		if c.Fields["edited_at"] != nil {
			t.Fatal("a new comment is marked edited")
		}
		same := w.mustWrite("owner", syncer.Write{Entity: "note_comment", ID: c.ID, Mode: syncer.Update, Fields: fields(map[string]any{"body": "Hi"})})
		if same.Fields["edited_at"] != nil {
			t.Fatal("a comment written with the same words is marked edited")
		}
		edited := w.mustWrite("owner", syncer.Write{Entity: "note_comment", ID: c.ID, Mode: syncer.Update, Fields: fields(map[string]any{"body": "Hello"})})
		if edited.Fields["edited_at"] == nil {
			t.Fatal("a comment whose words changed is not marked edited")
		}
	})
}

func TestETagMatches(t *testing.T) {
	etag := `"abc"`
	cases := []struct {
		header      string
		weak, match bool
	}{
		{`"abc"`, false, true},
		{`*`, false, true},
		{`"x", "abc"`, false, true},
		{`"x","y"`, false, false},
		{`W/"abc"`, false, false},
		{`W/"abc"`, true, true},
		{`"x", W/"abc"`, true, true},
		{`abc`, true, false},
	}
	for _, c := range cases {
		if got := syncer.ETagMatches(c.header, etag, c.weak); got != c.match {
			t.Errorf("ETagMatches(%q, weak %v) = %v", c.header, c.weak, got)
		}
	}
}

func describe(t *testing.T, name string) syncer.EntityInfo {
	for _, e := range syncer.Describe() {
		if e.Name == name {
			return e
		}
	}
	t.Fatalf("Describe has no %s", name)
	return syncer.EntityInfo{}
}

func TestRESTSight(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		shared, private := w.subnotebook("Shared"), w.subnotebook("Private")
		w.share(shared, true)
		mine, hidden := w.note(shared, "Seen"), w.note(private, "Hidden")
		home := w.mustWrite("owner", syncer.Write{Entity: "note", ID: topNote(w.ws), Mode: syncer.Create, Fields: fields(map[string]any{"title": "Of the owner alone"})})
		template := w.mustWrite("owner", syncer.Write{Entity: "note_template", Mode: syncer.Create, Fields: fields(map[string]any{"name": "Unannounced"})})

		// A guest neither changes nor reads what they cannot see.
		for id, entity := range map[string]string{hidden.ID: "note", home.ID: "note", template.ID: "note_template"} {
			field := "title"
			if entity == "note_template" {
				field = "name"
			}
			_, _, err := w.write("guest", syncer.Write{Entity: entity, ID: id, Mode: syncer.Update, Fields: fields(map[string]any{field: "Mine now"})})
			wantKind(t, err, apperr.NotFound)
			_, _, err = w.write("guest", syncer.Write{Entity: entity, ID: id, Mode: syncer.Delete})
			wantKind(t, err, apperr.NotFound)
			_, err = w.svc.Get(ctx, w.users["guest"], w.ws, entity, id)
			wantKind(t, err, apperr.NotFound)
		}
		w.mustWrite("guest", syncer.Write{Entity: "note", ID: mine.ID, Mode: syncer.Update, Fields: fields(map[string]any{"title": "Seen and changed"})})
		_, _, err := w.write("guest", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"subnotebook_id": private})})
		if err == nil {
			t.Fatal("a guest made a note in a subnotebook not theirs")
		}
		_, _, err = w.write("guest", syncer.Write{Entity: "note_template", Mode: syncer.Create, Fields: fields(map[string]any{"name": "Mine"})})
		wantKind(t, err, apperr.Forbidden)
		listed, err := w.svc.List(ctx, w.users["guest"], w.ws, "note_template", syncer.Query{})
		must(t, err)
		if len(listed.Rows) != 0 {
			t.Fatalf("a guest lists %d templates", len(listed.Rows))
		}

		// Lists show a guest only what they see, a page at a time.
		for range 3 {
			w.note(shared, "More")
			w.note(private, "Hidden")
		}
		var got []string
		after := ""
		for notes := 0; ; notes++ {
			page, err := w.svc.List(ctx, w.users["guest"], w.ws, "note", syncer.Query{After: after, Limit: 2})
			must(t, err)
			if len(page.Rows) != 2 && page.Next != "" {
				t.Fatalf("page %d holds %d rows and a next", notes, len(page.Rows))
			}
			for _, r := range page.Rows {
				if r.Fields["subnotebook_id"] != shared {
					t.Fatalf("the guest's list shows %v", r.Fields)
				}
				got = append(got, r.ID)
			}
			if page.Next == "" {
				break
			}
			after = page.Next
		}
		if len(got) != 4 {
			t.Fatalf("the guest listed %d notes, want 4", len(got))
		}

		// Filters: null included, and an enum's own empty value.
		list := func(entity string, filters map[string]string) []string {
			t.Helper()
			page, err := w.svc.List(ctx, w.users["owner"], w.ws, entity, syncer.Query{Filters: filters})
			must(t, err)
			ids := []string{}
			for _, r := range page.Rows {
				ids = append(ids, r.ID)
			}
			return ids
		}
		w.mustWrite("member", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"title": "Of the member alone"})})
		if got := list("note", map[string]string{"subnotebook_id": ""}); len(got) != 1 || got[0] != home.ID {
			t.Fatalf("what is in the owner's own Unfiled: %v", got)
		}
		below := w.mustWrite("owner", syncer.Write{Entity: "note", Mode: syncer.Create, Fields: fields(map[string]any{"parent_id": mine.ID})})
		if got := list("note", map[string]string{"subnotebook_id": shared, "parent_id": mine.ID}); len(got) != 1 || got[0] != below.ID {
			t.Fatalf("what is under a note: %v", got)
		}
		if got := list("note", map[string]string{"subnotebook_id": shared, "parent_id": ""}); len(got) != 4 {
			t.Fatalf("what is at the top of the subnotebook: %v", got)
		}
		w.mustWrite("owner", syncer.Write{Entity: "note_field", Mode: syncer.Create, Fields: fields(map[string]any{"note_id": mine.ID, "name": "Due", "kind": "date"})})
		if got := list("note_field", map[string]string{"kind": "date"}); len(got) != 1 {
			t.Fatalf("the dates: %v", got)
		}
		if _, err = w.svc.List(ctx, w.users["owner"], w.ws, "note", syncer.Query{Filters: map[string]string{"title": "Seen"}}); apperr.KindOf(err) != apperr.Invalid {
			t.Fatalf("a filter by title: %v", err)
		}
		_, err = w.svc.List(ctx, w.users["owner"], w.ws, "note_field", syncer.Query{Filters: map[string]string{"kind": "mood"}})
		wantKind(t, err, apperr.Invalid)
		// Strangers learn nothing about the notebook.
		_, err = w.svc.List(ctx, uuid.NewString(), w.ws, "note", syncer.Query{})
		wantKind(t, err, apperr.NotFound)
	})
}

func TestRESTDefaultsAreTheDatabases(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		wrong, err := w.svc.BareDefaults(context.Background(), w.ws, w.users["owner"])
		must(t, err)
		for _, msg := range wrong {
			t.Error(msg)
		}
	})
}

func TestRESTSortKeys(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/sortkey-vectors.json")
	must(t, err)
	var v struct {
		First   string
		After   [][2]string
		Invalid []string
	}
	must(t, json.Unmarshal(raw, &v))
	if got, _ := syncer.KeyAfter(""); got != v.First {
		t.Errorf("the first key = %s, want %s", got, v.First)
	}
	for _, c := range v.After {
		if got, err := syncer.KeyAfter(c[0]); err != nil || got != c[1] {
			t.Errorf("keyAfter(%s) = %s, %v; want %s", c[0], got, err, c[1])
		}
		if err := syncer.ValidateKey(c[1]); err != nil {
			t.Errorf("%s should be valid: %v", c[1], err)
		}
	}
	for _, k := range v.Invalid {
		if syncer.ValidateKey(k) == nil {
			t.Errorf("%q should be invalid", k)
		}
	}

	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		// "a0" sorts after "Zz" byte by byte, though not in most locales.
		wantStatus(t, w.push("owner", op("note_template", uuid.NewString(), hlcAt(now, "a"), map[string]any{"name": "One", "sort_key": "a0"}))[0], "applied")
		wantStatus(t, w.push("owner", op("note_template", uuid.NewString(), hlcAt(now, "a"), map[string]any{"name": "Two", "sort_key": "Zz"}))[0], "applied")
		third := w.mustWrite("owner", syncer.Write{Entity: "note_template", Mode: syncer.Create, Fields: fields(map[string]any{"name": "Three"})})
		if third.Fields["sort_key"] != "a1" {
			t.Fatalf("a new template's key = %v, want a1", third.Fields["sort_key"])
		}
		_, _, err := w.write("owner", syncer.Write{Entity: "note_template", Mode: syncer.Create, Fields: fields(map[string]any{"name": "Bad", "sort_key": "a00"})})
		wantKind(t, err, apperr.Invalid)
		// Notes go after the last in the subnotebook, wherever it is.
		p := w.subnotebook("Garden")
		first, second := w.note(p, "One"), w.note(p, "Two")
		if first.Fields["sort_key"] != "a0" || second.Fields["sort_key"] != "a1" {
			t.Fatalf("two notes' keys: %v, %v", first.Fields["sort_key"], second.Fields["sort_key"])
		}
		// Sync refuses a key the server cannot follow, as REST does, and
		// takes every key the app could make.
		for _, k := range v.Invalid {
			res := w.push("owner", op("note_template", uuid.NewString(), hlcAt(now, "a"), map[string]any{"name": "Odd", "sort_key": k}))[0]
			wantStatus(t, res, "rejected")
		}
		for _, c := range v.After[:5] {
			wantStatus(t, w.push("owner", op("note_template", uuid.NewString(), hlcAt(now, "a"), map[string]any{"name": "Fine", "sort_key": c[1]}))[0], "applied")
		}
		// A key from before the check, which the server cannot follow,
		// is passed over: a new row goes after the largest valid key.
		odd := uuid.NewString()
		wantStatus(t, w.push("owner", op("note_template", odd, hlcAt(now, "a"), map[string]any{"name": "Odd", "sort_key": "a5"}))[0], "applied")
		_, err = d.ExecContext(context.Background(), rebind(d, "UPDATE note_templates SET sort_key = ? WHERE id = ?"), "~~~", odd)
		must(t, err)
		four := w.mustWrite("owner", syncer.Write{Entity: "note_template", Mode: syncer.Create, Fields: fields(map[string]any{"name": "Four"})})
		if four.Fields["sort_key"] != "b01" { // after b00, the largest valid key
			t.Fatalf("a template after a key the server cannot follow got %v, want b01", four.Fields["sort_key"])
		}
	})
}

func TestDescribeCoversEveryEntity(t *testing.T) {
	want := []string{"subnotebook", "note_template", "note", "note_thread", "note_comment", "note_attachment",
		"note_field", "note_drawing", "drawing_shape", "folder", "file", "file_version", "note_file", "dictionary_word", "saved_search", "favorite", "notebook_theme"}
	got := syncer.Describe()
	if len(got) != len(want) {
		t.Fatalf("Describe lists %d entities, want %d", len(got), len(want))
	}
	for i, e := range got {
		if e.Name != want[i] || e.Collection == "" || e.Doc == "" || len(e.Fields) == 0 {
			t.Errorf("entity %d = %+v", i, e)
		}
		for _, f := range e.Fields {
			if !f.Required && !f.HasDefault && !f.ServerSet {
				t.Errorf("%s.%s is optional with no default", e.Name, f.Name)
			}
		}
	}
}
