package httpapi

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// download is an answer's bytes.
func (c *client) download(path string) (int, string, http.Header) {
	c.t.Helper()
	resp, err := c.http.Get(c.base + path)
	if err != nil {
		c.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		c.t.Fatal(err)
	}
	return resp.StatusCode, string(raw), resp.Header
}

func TestExportAndImport(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		s, c, ws := w.s, w.owner, w.ws
		from := c.subnotebook(ws, "House")
		note := c.make(ws, "notes", map[string]any{"subnotebook_id": from, "title": "Roof", "body": "Slates."})
		into := c.subnotebook(ws, "Copies")

		code, zip, h := c.download("/notebooks/" + ws + "/export?subnotebook=" + from)
		if code != 200 || !strings.HasPrefix(zip, "PK") || !strings.Contains(h.Get("Content-Disposition"), `filename="House `) {
			t.Fatalf("export = %d %q %v", code, zip, h)
		}
		if code, _, _ := c.download("/notebooks/" + ws + "/export?note=" + note); code != 200 {
			t.Fatalf("export of a note = %d", code)
		}

		base := "/notebooks/" + ws + "/imports"
		code, out := s.uploadFile(t, c, base, map[string]string{"subnotebook": into}, "House.zip", zip)
		look, _ := out["look"].(map[string]any)
		if code != 201 || look["name"] != "House" || look["notices"] == nil || look["known"] != true || look["new"].(map[string]any)["note"] != 1.0 {
			t.Fatalf("import = %d %v", code, out)
		}
		at := base + "/" + out["id"].(string)
		resp, look := c.do("POST", at+"/look", map[string]any{"update": true})
		if resp.StatusCode != 200 || look["same"] == 0.0 {
			t.Fatalf("look = %d %v", resp.StatusCode, look)
		}
		resp, made := c.do("POST", at, map[string]any{"subnotebook": into})
		if resp.StatusCode != 200 || made["notes"] != 1.0 {
			t.Fatalf("make = %d %v", resp.StatusCode, made)
		}
		// Asked again it says the same and makes nothing.
		if _, again := c.do("POST", at, map[string]any{"subnotebook": into}); again["first"] != made["first"] {
			t.Fatalf("made again: %v", again)
		}
		first := "/notebooks/" + ws + "/notes/" + made["first"].(string)
		if resp, n := c.do("GET", first, nil); resp.StatusCode != 200 || n["title"] != "Roof" || n["subnotebook_id"] != into {
			t.Fatalf("the note = %d %v", resp.StatusCode, n)
		}
		if resp, _ := c.do("POST", at+"/undo", nil); resp.StatusCode != 204 {
			t.Fatalf("undo = %d", resp.StatusCode)
		}
		if _, n := c.do("GET", first, nil); n["deleted_at"] == nil {
			t.Fatalf("the note after it was undone = %v", n)
		}
		if resp, _ := c.do("POST", at+"/undo", nil); resp.StatusCode != 404 {
			t.Fatalf("undone twice = %d", resp.StatusCode)
		}

		// Not a zip, and somebody else's.
		if code, out := s.uploadFile(t, c, base, nil, "x.zip", "not a zip"); code != 400 {
			t.Fatalf("not a zip = %d %v", code, out)
		}
		code, out = s.uploadFile(t, c, base, nil, "House.zip", zip)
		if code != 201 {
			t.Fatal(out)
		}
		other := s.join(t, c, ws, "other@example.com", "Other", "member")
		at = base + "/" + out["id"].(string)
		for _, path := range []string{at, at + "/look", at + "/undo"} {
			if resp, _ := other.do("POST", path, map[string]any{}); resp.StatusCode != 404 {
				t.Errorf("another's import: %s = %d", path, resp.StatusCode)
			}
		}
		if resp, _ := c.do("DELETE", at, nil); resp.StatusCode != 204 {
			t.Errorf("drop = %d", resp.StatusCode)
		}

		// A token exports and does not import.
		if code, _ := tokenCall(t, s, w.reader, "GET", "/notebooks/"+ws+"/export", "", nil); code != 200 {
			t.Errorf("a token's export = %d", code)
		}
		if code, _ := tokenCall(t, s, w.changer, "POST", base, "", nil); code != 403 {
			t.Errorf("a token's import = %d", code)
		}
	})
}
