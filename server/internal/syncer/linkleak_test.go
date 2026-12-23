package syncer_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A rename reaches only the documents whose readers all see what was
// renamed, so a hidden page's new title never shows in a guest's page; and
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
			op("page", secret, hlcAt(now, "a"), newPage(hidden, nil, "Layoffs")),
			op("page", open, hlcAt(now, "a"), newPage(shared, nil, "Paint")),
			op("page", inShared, hlcAt(now, "a"), newPage(shared, nil, "What the guest reads")),
			op("page", inHidden, hlcAt(now, "a"), newPage(hidden, nil, "What the guest cannot read")),
		)
		w.push("owner",
			op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(inShared, edit(t, 80, "See [Layoffs](/?page="+secret+") and [Paint](/?page="+open+")."))),
			op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(inHidden, edit(t, 81, "After [Paint](/?page="+open+")."))),
		)
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("page", secret, hlcAt(later, "a"), map[string]any{"title": "Layoffs in March"}))[0], "applied")
		if got := w.rowFields("page", inShared)["body"]; got != "See [Layoffs](/?page="+secret+") and [Paint](/?page="+open+")." {
			t.Errorf("the guest's page reads %q", got)
		}

		// The guest renames a page a hidden document links to.
		wantStatus(t, w.push("guest", op("page", open, hlcAt(later.Add(time.Second), "g"), map[string]any{"title": "Paint the hall"}))[0], "applied")
		if got := w.rowFields("page", inHidden)["body"]; got != "After [Paint the hall](/?page="+open+")." {
			t.Errorf("the hidden page reads %q", got)
		}
		if got := w.rowFields("page", inShared)["body"]; got != "See [Layoffs](/?page="+secret+") and [Paint the hall](/?page="+open+")." {
			t.Errorf("the guest's page reads %q", got)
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
			op("page", secret, hlcAt(now, "a"), newPage(hidden, nil, "Layoffs")),
			op("page", inShared, hlcAt(now, "a"), newPage(shared, nil, "What the guest reads")),
			op("page", inHidden, hlcAt(now, "a"), newPage(hidden, nil, "What the guest cannot read")),
		)
		// The guest's document links to it first, so the rename meets it
		// first.
		w.push("owner", op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(inShared, edit(t, 82, "See [Layoffs](/?page="+secret+")."))))
		w.push("owner", op("page_update", uuid.NewString(), hlcAt(now, "a"), pageRow(inHidden, edit(t, 83, "After [Layoffs](/?page="+secret+")."))))
		later := now.Add(time.Second)
		wantStatus(t, w.push("owner", op("page", secret, hlcAt(later, "a"), map[string]any{"title": "Layoffs in March"}))[0], "applied")
		if got := w.rowFields("page", inShared)["body"]; got != "See [Layoffs](/?page="+secret+")." {
			t.Errorf("the guest's page reads %q", got)
		}
		if got := w.rowFields("page", inHidden)["body"]; got != "After [Layoffs in March](/?page="+secret+")." {
			t.Errorf("the hidden page reads %q", got)
		}
	})
}
