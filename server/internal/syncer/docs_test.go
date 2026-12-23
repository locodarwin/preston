package syncer_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// edit is a device's edit to a document: the update that turns the
// document its updates come to into the one given by Markdown.
func edit(t *testing.T, client uint64, md string, base ...[]byte) []byte {
	t.Helper()
	u, err := ydoc.Replace(base, ydoc.Parse(md), client)
	if err != nil || u == nil {
		t.Fatalf("edit to %q: %v", md, err)
	}
	return u
}

func encode(update []byte) string { return base64.StdEncoding.EncodeToString(update) }

func noteRow(note string, update []byte) map[string]any {
	return map[string]any{"note_id": note, "data": encode(update), "deleted_at": nil}
}

// rowFields is a row's fields as the owner's bootstrap holds them.
func (w *world) rowFields(entity, id string) map[string]any {
	w.t.Helper()
	for _, role := range append([]string{"owner"}, slices.Sorted(maps.Keys(w.users))...) {
		if r, ok := w.snapshotOf(role, entity, id); ok {
			return r.Fields
		}
	}
	w.t.Fatalf("no %s %s", entity, id)
	return nil
}

// docOf is a note's document as its live rows hold it.
func (w *world) docOf(note string) (*ydoc.Node, int) {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users["owner"], w.ws)
	must(w.t, err)
	var updates [][]byte
	for _, r := range snap.Rows {
		if r.Entity == "note_update" && r.Fields["note_id"] == note && r.Fields["deleted_at"] == nil {
			b, err := base64.StdEncoding.DecodeString(r.Fields["data"].(string))
			must(w.t, err)
			updates = append(updates, b)
		}
	}
	doc, err := ydoc.Read(updates...)
	must(w.t, err)
	return doc, len(updates)
}

func TestADocumentRendersItsBody(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		note := uuid.NewString()
		p := w.subnotebook("Garden")
		wantStatus(t, w.push("owner", op("note", note, hlcAt(now, "a"), newNote(p, nil, "Beds")))[0], "applied")

		first := edit(t, 11, "Buy **cedar** boards.")
		wantStatus(t, w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(note, first)))[0], "applied")
		if got := w.rowFields("note", note)["body"]; got != "Buy **cedar** boards." {
			t.Fatalf("body = %q", got)
		}

		// A second device edits from the same start: both edits stay.
		a := edit(t, 11, "Buy **cedar** boards.\n\nCut them to length.", first)
		b := edit(t, 12, "## Beds\n\nBuy **cedar** boards.", first)
		w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(note, a)))
		w.push("member", op("note_update", uuid.NewString(), hlcAt(now, "b"), noteRow(note, b)))
		want := "## Beds\n\nBuy **cedar** boards.\n\nCut them to length."
		if got := w.rowFields("note", note)["body"]; got != want {
			t.Fatalf("merged body = %q, want %q", got, want)
		}

		// Something that is not a Yjs update is refused.
		res := w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), map[string]any{"note_id": note, "data": "bm90IHlqcw==", "deleted_at": nil}))
		wantStatus(t, res[0], "rejected")
		res = w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), map[string]any{"note_id": note, "data": "!!", "deleted_at": nil}))
		wantStatus(t, res[0], "rejected")
		// And so is one that claims more values than it has bytes for, at
		// once, leaving the database free for the next edit.
		res = w.push("member", op("note_update", uuid.NewString(), hlcAt(now, "b"), map[string]any{"note_id": note, "data": "AQEBAAIBAP//////////fw==", "deleted_at": nil}))
		wantStatus(t, res[0], "rejected")
		wantStatus(t, w.push("owner", op("note", note, hlcAt(now.Add(time.Second), "a"), map[string]any{"title": "Raised beds"}))[0], "applied")
	})
}

func TestAWriteToTheBodyBecomesARowOfTheDocument(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		note := uuid.NewString()
		p := w.subnotebook("Garden")
		made := newNote(p, nil, "Beds")
		made["body"] = "First try.\n\n- one\n- two"
		w.push("owner", op("note", note, hlcAt(now, "a"), made))
		doc, rows := w.docOf(note)
		if rows != 1 || ydoc.Markdown(doc) != "First try.\n\n- one\n- two" {
			t.Fatalf("document = %q in %d rows", ydoc.Markdown(doc), rows)
		}

		// A device edits the list while REST changes the first paragraph:
		// the device's edit survives, in a block REST left alone.
		var base [][]byte
		snap, err := w.svc.Bootstrap(context.Background(), w.users["owner"], w.ws)
		must(t, err)
		for _, r := range snap.Rows {
			if r.Entity == "note_update" {
				b, _ := base64.StdEncoding.DecodeString(r.Fields["data"].(string))
				base = append(base, b)
			}
		}
		device := edit(t, 21, "First try.\n\n- one\n- two\n- three", base...)
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: note, Mode: syncer.Update, Fields: fields(map[string]any{"body": "Second try.\n\n- one\n- two"})})
		w.push("member", op("note_update", uuid.NewString(), hlcAt(now.Add(time.Second), "b"), noteRow(note, device)))
		want := "Second try.\n\n- one\n- two\n- three"
		if got := w.rowFields("note", note)["body"]; got != want {
			t.Fatalf("body = %q, want %q", got, want)
		}
		doc, _ = w.docOf(note)
		if got := ydoc.Markdown(doc); got != want {
			t.Fatalf("document = %q, want %q", got, want)
		}
	})
}

func TestADocumentsRowsAreMerged(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		note := uuid.NewString()
		p := w.subnotebook("Garden")
		w.push("owner", op("note", note, hlcAt(now, "a"), newNote(p, nil, "Long one")))
		var updates [][]byte
		text := "Start."
		for i := 0; i < 80; i++ {
			text += " More."
			u := edit(t, 40, text, updates...)
			updates = append(updates, u)
			w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(note, u)))
		}
		doc, rows := w.docOf(note)
		if ydoc.Markdown(doc) != text {
			t.Fatalf("document after merging = %q", ydoc.Markdown(doc))
		}
		if rows >= 64 {
			t.Fatalf("%d rows, not merged", rows)
		}
		// The rows merged away are gone from the database, not in the trash.
		if n := w.count("note_updates", "note_id = ?", note); n != rows {
			t.Fatalf("%d rows in the database, %d live", n, rows)
		}
		// A device that had the old rows hears they are gone.
		changes, err := w.svc.Pull(context.Background(), w.users["member"], w.ws, 0)
		must(t, err)
		deleted := 0
		for _, c := range changes.Changes {
			if c.Entity == "note_update" && c.Fields["deleted_at"] != nil && c.Fields["data"] == nil {
				deleted++
			}
		}
		if deleted == 0 {
			t.Fatal("no deletes of merged rows in the log")
		}
		if got := w.rowFields("note", note)["body"]; got != text {
			t.Fatalf("body = %q", got)
		}
	})
}

// The rows of one push have one time, so their IDs say in which order they are
// read, which is any order. Yjs would leave most of this note out.
func TestADocumentsRowsAreReadInAnyOrder(t *testing.T) {
	b, err := os.ReadFile("../../../shared/row-vectors.json")
	must(t, err)
	var cases []struct {
		Name  string   `json:"name"`
		First []string `json:"first"`
	}
	must(t, json.Unmarshal(b, &cases))
	if cases[0].Name != "crossed" || len(cases[0].First) != 5 {
		t.Fatalf("the first case is %q", cases[0].Name)
	}
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		note := uuid.NewString()
		w.push("owner", op("note", note, hlcAt(now, "a"), newNote(w.subnotebook("Harbor"), nil, "A note")))
		var updates [][]byte
		var ops []syncer.Op
		// As they were written; the file has them by their IDs.
		for _, i := range []int{2, 3, 0, 4, 1} {
			u, err := base64.StdEncoding.DecodeString(cases[0].First[i])
			must(t, err)
			updates = append(updates, u)
			ops = append(ops, op("note_update", fmt.Sprintf("00000000-0000-4000-8000-00000000000%d", i+1), hlcAt(now, "a"), noteRow(note, u)))
		}
		for _, r := range w.push("owner", ops...) {
			wantStatus(t, r, "applied")
		}
		text := "The very old grey fishing boat left."
		says := func(when string) {
			t.Helper()
			if got := w.rowFields("note", note)["body"]; got != text {
				t.Fatalf("%s, the body is %q, not %q", when, got, text)
			}
			if doc, _ := w.docOf(note); ydoc.Markdown(doc) != text {
				t.Fatalf("%s, the document is %q, not %q", when, ydoc.Markdown(doc), text)
			}
		}
		says("sent")
		for range 70 {
			text += " On."
			u := edit(t, 40, text, updates...)
			updates = append(updates, u)
			w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(note, u)))
		}
		says("merged")
		if _, rows := w.docOf(note); rows >= 64 {
			t.Fatalf("%d rows, not merged", rows)
		}
		// Written over from outside, and so a restore too.
		text = "The very old grey fishing boat left.\n\nNobody saw it."
		w.mustWrite("owner", syncer.Write{Entity: "note", ID: note, Mode: syncer.Update, Fields: fields(map[string]any{"body": text})})
		says("written over")
	})
}

func TestAGuestSeesOnlyTheDocumentsOfTheirSubnotebooks(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared := w.subnotebook("Shared")
		hidden := w.subnotebook("Hidden")
		w.share(shared, true)
		a, b := uuid.NewString(), uuid.NewString()
		w.push("owner", op("note", a, hlcAt(now, "a"), newNote(shared, nil, "Seen")), op("note", b, hlcAt(now, "a"), newNote(hidden, nil, "Not seen")))
		w.push("owner",
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(a, edit(t, 50, "Shared words"))),
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(b, edit(t, 51, "Hidden words"))))
		snap, err := w.svc.Bootstrap(context.Background(), w.users["guest"], w.ws)
		must(t, err)
		for _, r := range snap.Rows {
			if r.Entity == "note_update" && r.Fields["note_id"] != a {
				t.Fatalf("the guest got a row of a hidden note's document")
			}
		}
		// The guest writes in the shared note, not the hidden one.
		wantStatus(t, w.push("guest", op("note_update", uuid.NewString(), hlcAt(now, "g"), noteRow(a, edit(t, 52, "From the guest"))))[0], "applied")
		wantStatus(t, w.push("guest", op("note_update", uuid.NewString(), hlcAt(now, "g"), noteRow(b, edit(t, 53, "Sneaky"))))[0], "rejected")
	})
}

// Nobody but the server takes a row out of a document: the rows after it
// were built on it, and the text with it would be gone for everyone.
func TestOnlyTheServerDeletesADocumentsRows(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p := w.subnotebook("House")
		w.share(p, true)
		target, id := w.note(p, "One").ID, uuid.NewString()
		first := edit(t, 11, "Three hundred notes.")
		w.all("owner", op("note_update", id, later(1), noteRow(target, first)))
		for _, role := range []string{"guest", "member", "owner"} {
			wantRefused(t, "a "+role+" deleting a row", w.push(role, op("note_update", id, later(2), deletedNow()))[0], "Only the server")
		}
		wantRefused(t, "a row made deleted", w.push("owner", op("note_update", uuid.NewString(), later(2), merge(noteRow(target, first), deletedNow())))[0], "Only the server")
		w.all("owner", op("note_update", uuid.NewString(), later(3), noteRow(target, edit(t, 11, "Three hundred notes.\n\nMore.", first))))
		if got := w.rowFields("note", target)["body"]; got != "Three hundred notes.\n\nMore." {
			t.Errorf("the note says %q", got)
		}
	})
}
