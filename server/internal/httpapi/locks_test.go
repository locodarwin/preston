package httpapi

import (
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A locked page refuses every change through REST with the same words, and
// takes it once unlocked.
func TestALockedPageRefusesTheAPI(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		page := "/libraries/" + w.ws + "/pages/" + w.owner.biblePage(w.ws, "", "Plan")
		owner := w.owner.userID()
		patch := func(body string) (int, map[string]any) {
			t.Helper()
			return tokenCall(t, w.s, w.writer, "PATCH", page, body, nil)
		}

		// Locking through REST names oneself; when is filled in.
		if code, out := patch(`{"locked_by":"someone-else"}`); code != 403 {
			t.Fatalf("a lock in someone else's name = %d %v", code, out)
		}
		code, locked := patch(`{"locked_by":"` + owner + `"}`)
		if code != 200 || locked["locked_by"] != owner || locked["locked_at"] == nil {
			t.Fatalf("lock = %d %v", code, locked)
		}

		refused := func(what string, code int, out map[string]any) {
			t.Helper()
			if code != 409 || out["error"] != syncer.LockedCode || out["message"] != syncer.LockedMessage {
				t.Errorf("%s = %d %v", what, code, out)
			}
		}
		code, out := patch(`{"title":"Renamed"}`)
		refused("a rename", code, out)
		code, out = patch(`{"body":"More."}`)
		refused("new text", code, out)
		code, out = tokenCall(t, w.s, w.writer, "DELETE", page, "", nil)
		refused("a delete", code, out)

		// Unlocked, it takes the change.
		if code, out := patch(`{"locked_by":null}`); code != 200 || out["locked_at"] != nil {
			t.Fatalf("unlock = %d %v", code, out)
		}
		if code, out := patch(`{"body":"More."}`); code != 200 || out["body"] != "More." {
			t.Errorf("new text after unlocking = %d %v", code, out)
		}
	})
}
