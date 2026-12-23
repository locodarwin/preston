package syncer_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A rename reaches only the documents whose readers all see what was
// renamed, so a hidden note's new title never shows in a guest's note; and
// it is the server's own edit, so a guest's rename never fails on, or
// tells them of, a document they cannot see.
func TestRenamingTellsNoOneWhatTheyCannotSee(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared := w.subnotebook("Shared")
		hidden := w.subnotebook("Hidden")
		w.share(shared, true)
		secret, open := uuid.NewString(), uuid.NewString()
		inShared, inHidden := uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("note", secret, hlcAt(now, "a"), newNote(hidden, nil, "Layoffs")),
			op("note", open, hlcAt(now, "a"), newNote(shared, nil, "Paint")),
			op("note", inShared, hlcAt(now, "a"), newNote(shared, nil, "What the guest reads")),
			op("note", inHidden, hlcAt(now, "a"), newNote(hidden, nil, "What the guest cannot read")),
		)
		w.push("owner",
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(inShared, edit(t, 80, "See [Layoffs](/?note="+secret+") and [Paint](/?note="+open+")."))),
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(inHidden, edit(t, 81, "After [Paint](/?note="+open+")."))),
		)
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("note", secret, hlcAt(later, "a"), map[string]any{"title": "Layoffs in March"}))[0], "applied")
		if got := w.rowFields("note", inShared)["body"]; got != "See [Layoffs](/?note="+secret+") and [Paint](/?note="+open+")." {
			t.Errorf("the guest's note reads %q", got)
		}

		// The guest renames a note a hidden document links to.
		wantStatus(t, w.push("guest", op("note", open, hlcAt(later.Add(time.Second), "g"), map[string]any{"title": "Paint the hall"}))[0], "applied")
		if got := w.rowFields("note", inHidden)["body"]; got != "After [Paint the hall](/?note="+open+")." {
			t.Errorf("the hidden note reads %q", got)
		}
		if got := w.rowFields("note", inShared)["body"]; got != "See [Layoffs](/?note="+secret+") and [Paint the hall](/?note="+open+")." {
			t.Errorf("the guest's note reads %q", got)
		}
	})
}

// A document whose readers don't all see what was renamed is passed over,
// and the rename goes on to the documents after it.
func TestRenamingGoesOnPastADocumentItPassesOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared := w.subnotebook("Shared")
		hidden := w.subnotebook("Hidden")
		w.share(shared, true)
		secret, inShared, inHidden := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("note", secret, hlcAt(now, "a"), newNote(hidden, nil, "Layoffs")),
			op("note", inShared, hlcAt(now, "a"), newNote(shared, nil, "What the guest reads")),
			op("note", inHidden, hlcAt(now, "a"), newNote(hidden, nil, "What the guest cannot read")),
		)
		// The guest's document links to it first, so the rename meets it
		// first.
		w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(inShared, edit(t, 82, "See [Layoffs](/?note="+secret+")."))))
		w.push("owner", op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(inHidden, edit(t, 83, "After [Layoffs](/?note="+secret+")."))))
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("note", secret, hlcAt(later, "a"), map[string]any{"title": "Layoffs in March"}))[0], "applied")
		if got := w.rowFields("note", inShared)["body"]; got != "See [Layoffs](/?note="+secret+")." {
			t.Errorf("the guest's note reads %q", got)
		}
		if got := w.rowFields("note", inHidden)["body"]; got != "After [Layoffs in March](/?note="+secret+")." {
			t.Errorf("the hidden note reads %q", got)
		}
	})
}
