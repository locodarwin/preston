package httpapi

import (
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// A file checked out on the desktop path: checked out and downloaded,
// refused to everyone else by every route, checked in with an upload; and
// released by an owner who says so.
func TestCheckingAFileOutAndIn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		base := "/notebooks/" + w.ws + "/"
		code, up := w.s.uploadFile(t, w.owner, base+"file-uploads", nil, "Plan.docx", "PK1")
		if code != 201 {
			t.Fatalf("upload = %d %v", code, up)
		}
		file := up["file"].(map[string]any)["id"].(string)
		out1, in1 := base+"files/"+file+"/check-out", base+"files/"+file+"/check-in"
		dana := w.s.join(t, w.owner, w.ws, "dana@example.com", "Dana", "member")
		danaID := dana.userID()

		// Dana checks it out, and is given the version to download.
		resp, out := dana.do("POST", out1, nil)
		if resp.StatusCode != 200 || named(out["file"], "checked_out_by") != danaID || named(out["file"], "checked_out_at") == "" {
			t.Fatalf("check out = %d %v", resp.StatusCode, out)
		}
		since := named(out["file"], "checked_out_at")
		version := named(out["version"], "id")
		if r, raw := dana.request("GET", base+"file-versions/"+version+"/file?download=true", nil); r.StatusCode != 200 || string(raw) != "PK1" {
			t.Fatalf("download = %d %q", r.StatusCode, raw)
		}
		// Again changes nothing.
		if resp, out := dana.do("POST", out1, nil); resp.StatusCode != 200 || named(out["file"], "checked_out_at") != since {
			t.Fatalf("check out again = %d %v", resp.StatusCode, out)
		}

		// Everyone else is refused, saying who has it.
		refused := func(what string, code int, out map[string]any) {
			t.Helper()
			msg, _ := out["message"].(string)
			if code != 409 || out["error"] != syncer.CheckedOutCode || !strings.HasPrefix(msg, "Dana has this file checked out") {
				t.Errorf("%s = %d %v", what, code, out)
			}
		}
		code, out = w.s.uploadFile(t, w.owner, base+"files/"+file+"/versions", nil, "Plan.docx", "PK2")
		refused("the owner's new version", code, out)
		code, out = tokenCall(t, w.s, w.changer, "DELETE", base+"files/"+file, "", nil)
		refused("a REST delete", code, out)
		code, out = tokenCall(t, w.s, w.changer, "POST", out1, "", nil)
		refused("taking the check-out", code, out)
		code, out = tokenCall(t, w.s, w.changer, "POST", in1, "", nil)
		refused("checking in Dana's check-out", code, out)
		if out["field"] != "release" {
			t.Errorf("checking in Dana's names no way on: %v", out)
		}
		// Renaming is anyone's.
		if code, out := tokenCall(t, w.s, w.changer, "PATCH", base+"files/"+file, `{"name":"Plan v2.docx"}`, nil); code != 200 {
			t.Errorf("rename = %d %v", code, out)
		}

		// Dana uploads a new version and checks in at once.
		code, out = w.s.uploadFile(t, dana, base+"files/"+file+"/versions", map[string]string{"check_in": "true"}, "Plan.docx", "PK3")
		if code != 201 {
			t.Fatalf("check in with an upload = %d %v", code, out)
		}
		if f := out["file"].(map[string]any)["fields"].(map[string]any); f["checked_out_by"] != nil || f["checked_out_at"] != nil {
			t.Fatalf("still checked out: %v", f)
		}

		// An owner releases someone else's, when they say so.
		dana.do("POST", out1, nil)
		if code, out := tokenCall(t, w.s, w.changer, "POST", in1, `{"release":true}`, nil); code != 200 || named(out["file"], "checked_out_by") != "" {
			t.Errorf("release = %d %v", code, out)
		}
		// A read-only token takes nothing; one that writes gets the newest version.
		if code, out := tokenCall(t, w.s, w.reader, "POST", out1, "", nil); code != 403 {
			t.Errorf("check out with read only = %d %v", code, out)
		}
		code, out = tokenCall(t, w.s, w.changer, "POST", out1, "", nil)
		if code != 200 || named(out["file"], "checked_out_by") != w.owner.userID() || out["version"].(map[string]any)["number"] != float64(2) {
			t.Fatalf("check out by token = %d %v", code, out)
		}
		// Dana, a member, can't release the owner's.
		if resp, out := dana.do("POST", in1, map[string]any{"release": true}); resp.StatusCode != 409 {
			t.Errorf("a member releasing = %d %v", resp.StatusCode, out)
		}
		if code, out := tokenCall(t, w.s, w.changer, "POST", in1, "", nil); code != 200 || named(out["file"], "checked_out_by") != "" {
			t.Errorf("check in = %d %v", code, out)
		}
		// Nor does a file in the trash, or one that never was, go out.
		if code, _ := tokenCall(t, w.s, w.changer, "DELETE", base+"files/"+file, "", nil); code != 204 {
			t.Fatalf("delete = %d", code)
		}
		if code, out := tokenCall(t, w.s, w.changer, "POST", out1, "", nil); code != 400 {
			t.Errorf("one in the trash = %d %v", code, out)
		}
		if code, _ := tokenCall(t, w.s, w.changer, "POST", base+"files/none/check-out", "", nil); code != 404 {
			t.Errorf("no such file = %d", code)
		}
	})
}
