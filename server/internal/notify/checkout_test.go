package notify_test

import (
	"strings"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// The holder of a check-out hears when an owner releases it, and once when
// they have had it three days; the notice leads to the file.
func TestCheckoutNotices(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		up, err := w.sync.CreateFile(w.ctx, w.users["member"], w.ws, syncer.NewFile{SubnotebookID: w.subnotebook, Name: "Proposal.docx", Mime: "application/octet-stream", StorageKey: "k1", Size: 3}, syncer.Limits{})
		must(t, err)
		file := up.File.ID

		// Checking out and in tells nobody.
		w.push("member", "file", file, map[string]any{"checked_out_by": w.users["member"]})
		w.push("member", "file", file, map[string]any{"checked_out_by": nil})
		w.run()
		want(t, w.inbox("member"))

		// Released by the owner: the member hears, from the owner.
		w.push("member", "file", file, map[string]any{"checked_out_by": w.users["member"]})
		w.push("owner", "file", file, map[string]any{"checked_out_by": nil})
		w.run()
		want(t, w.inbox("member"), "file_checkout: Shawn released your check-out of Proposal.docx")
		want(t, w.inbox("owner"))
		page, err := w.svc.List(w.ctx, w.users["member"], "", 10)
		must(t, err)
		if url := page.Items[0].URL; url != "/subnotebooks/"+w.subnotebook+"?file="+file+"&tab=files&ws="+w.ws {
			t.Errorf("leads to %s", url)
		}

		// Held four days: one reminder, then no more for that check-out.
		w.push("guest", "file", file, map[string]any{"checked_out_by": w.users["guest"]})
		w.clock = time.Now().Add(4 * 24 * time.Hour)
		must(t, w.svc.RemindCheckouts(w.ctx))
		must(t, w.svc.RemindCheckouts(w.ctx))
		want(t, w.inbox("guest"), "file_checkout: You still have Proposal.docx checked out")
		// One held a day isn't due yet.
		w.push("guest", "file", file, map[string]any{"checked_out_by": nil})
		w.push("owner", "file", file, map[string]any{"checked_out_by": w.users["owner"]})
		w.clock = time.Now().Add(24 * time.Hour)
		must(t, w.svc.RemindCheckouts(w.ctx))
		want(t, w.inbox("owner"))

		// A guest no longer shown the subnotebook no longer sees what it said.
		q := "DELETE FROM subnotebook_people WHERE subnotebook_id = ? AND user_id = ?"
		if d.Dialect == db.Postgres {
			q = "DELETE FROM subnotebook_people WHERE subnotebook_id = $1 AND user_id = $2"
		}
		_, err = d.ExecContext(w.ctx, q, w.subnotebook, w.users["guest"])
		must(t, err)
		want(t, w.inbox("guest"))
		if got := strings.Join(w.inbox("member"), "|"); !strings.Contains(got, "released") {
			t.Errorf("member's list: %s", got)
		}
	})
}

// Nobody is sent a notice of a file they can no longer see: a guest whose
// subnotebook was taken from them while they had its file checked out, or someone
// who has left the notebook. Nothing is kept for them either.
func TestCheckoutNoticesGoOnlyToThoseWhoSeeTheFile(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		for _, role := range []string{"guest", "member"} {
			up, err := w.sync.CreateFile(w.ctx, w.users["owner"], w.ws, syncer.NewFile{SubnotebookID: w.subnotebook, Name: role + ".docx", Mime: "application/octet-stream", StorageKey: "k-" + role, Size: 3}, syncer.Limits{})
			must(t, err)
			w.push(role, "file", up.File.ID, map[string]any{"checked_out_by": w.users[role]})
			q := "DELETE FROM subnotebook_people WHERE user_id = ?"
			if role == "member" {
				q = "DELETE FROM memberships WHERE user_id = ?"
			}
			if d.Dialect == db.Postgres {
				q = strings.Replace(q, "?", "$1", 1)
			}
			_, err = d.ExecContext(w.ctx, q, w.users[role])
			must(t, err)

			w.clock = time.Now().Add(4 * 24 * time.Hour)
			must(t, w.svc.RemindCheckouts(w.ctx))
			w.push("owner", "file", up.File.ID, map[string]any{"checked_out_by": nil})
			w.run()
			if n := w.stored(role); n != 0 {
				t.Errorf("%d notices are kept for a %s who can't see the file", n, role)
			}
		}
	})
}
