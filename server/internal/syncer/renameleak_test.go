package syncer_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A rename reaches only the documents whose readers all see what was
// renamed, so a hidden section's new title never shows in a guest's page; and
// it is the server's own edit, so a guest's rename never fails on, or
// tells them of, a document they cannot see.
func TestRenamingTellsNoOneWhatTheyCannotSee(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared := w.project("Shared")
		hidden := w.project("Hidden")
		w.share(shared, true)
		secret, open := uuid.NewString(), uuid.NewString()
		inShared, inHidden := uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("section", secret, hlcAt(now, "a"), newSection(hidden, "Layoffs")),
			op("section", open, hlcAt(now, "a"), newSection(shared, "Paint")),
			op("section", inShared, hlcAt(now, "a"), newSection(shared, "What the guest reads")),
			op("section", inHidden, hlcAt(now, "a"), newSection(hidden, "What the guest cannot read")),
		)
		w.push("owner",
			op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(inShared, edit(t, 80, "See [Layoffs](/?section="+secret+") and [Paint](/?section="+open+")."))),
			op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(inHidden, edit(t, 81, "After [Paint](/?section="+open+")."))),
		)
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("section", secret, hlcAt(later, "a"), map[string]any{"title": "Layoffs in March"}))[0], "applied")
		if got := w.rowFields("section", inShared)["body"]; got != "See [Layoffs](/?section="+secret+") and [Paint](/?section="+open+")." {
			t.Errorf("the guest's section reads %q", got)
		}

		// The guest renames a section a hidden document links to.
		wantStatus(t, w.push("guest", op("section", open, hlcAt(later.Add(time.Second), "g"), map[string]any{"title": "Paint the hall"}))[0], "applied")
		if got := w.rowFields("section", inHidden)["body"]; got != "After [Paint the hall](/?section="+open+")." {
			t.Errorf("the hidden section reads %q", got)
		}
		if got := w.rowFields("section", inShared)["body"]; got != "See [Layoffs](/?section="+secret+") and [Paint the hall](/?section="+open+")." {
			t.Errorf("the guest's section reads %q", got)
		}
	})
}

// A document whose readers don't all see what was renamed is passed over,
// and the rename goes on to the documents after it.
func TestRenamingGoesOnPastADocumentItPassesOver(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		shared := w.project("Shared")
		hidden := w.project("Hidden")
		w.share(shared, true)
		secret, inShared, inHidden := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("section", secret, hlcAt(now, "a"), newSection(hidden, "Layoffs")),
			op("section", inShared, hlcAt(now, "a"), newSection(shared, "What the guest reads")),
			op("section", inHidden, hlcAt(now, "a"), newSection(hidden, "What the guest cannot read")),
		)
		// The guest's document links to it first, so the rename meets it
		// first.
		w.push("owner", op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(inShared, edit(t, 82, "See [Layoffs](/?section="+secret+")."))))
		w.push("owner", op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(inHidden, edit(t, 83, "After [Layoffs](/?section="+secret+")."))))
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("section", secret, hlcAt(later, "a"), map[string]any{"title": "Layoffs in March"}))[0], "applied")
		if got := w.rowFields("section", inShared)["body"]; got != "See [Layoffs](/?section="+secret+")." {
			t.Errorf("the guest's section reads %q", got)
		}
		if got := w.rowFields("section", inHidden)["body"]; got != "After [Layoffs in March](/?section="+secret+")." {
			t.Errorf("the hidden section reads %q", got)
		}
	})
}
