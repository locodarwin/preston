package httpapi

import (
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/ids"
)

func TestFilesUploads(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		c := s.browser(t)
		s.setup(t, c)
		_, list := c.doList("GET", "/notebooks")
		ws := list[0]["id"].(string)
		base := "/notebooks/" + ws + "/"

		// A dropped folder's file: the folder is made, the name is the path's.
		code, out := s.uploadFile(t, c, base+"file-uploads", map[string]string{"path": "Screens/Board.png"}, "ignored.png", "\x89PNG\r\n\x1a\nhello")
		if code != 201 {
			t.Fatalf("upload = %d %v", code, out)
		}
		file := out["file"].(map[string]any)
		version := out["version"].(map[string]any)
		fields := file["fields"].(map[string]any)
		if fields["name"] != "Board.png" || fields["folder_id"] == nil {
			t.Fatalf("file = %v", fields)
		}
		resp, raw := c.request("GET", base+"file-versions/"+version["id"].(string)+"/file", nil)
		if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "image/png" || string(raw) != "\x89PNG\r\n\x1a\nhello" {
			t.Fatalf("download = %d %s %q", resp.StatusCode, resp.Header.Get("Content-Type"), raw)
		}
		if resp.Header.Get("Content-Security-Policy") == "" {
			t.Fatal("a file served with no policy")
		}
		resp, _ = c.request("GET", base+"file-versions/"+version["id"].(string)+"/file?download=true", nil)
		if resp.Header.Get("Content-Type") != "application/octet-stream" {
			t.Fatalf("download=true served as %s", resp.Header.Get("Content-Type"))
		}

		// A document sent as bytes takes its type from its name.
		code, out = s.uploadFile(t, c, base+"file-uploads", nil, "Plan.docx", "PK")
		if code != 201 {
			t.Fatalf("upload docx = %d %v", code, out)
		}
		docx := out["file"].(map[string]any)["id"].(string)
		if mime := out["version"].(map[string]any)["fields"].(map[string]any)["mime"]; mime != "application/vnd.openxmlformats-officedocument.wordprocessingml.document" {
			t.Fatalf("a .docx is %v", mime)
		}
		code, out = s.uploadFile(t, c, base+"files/"+docx+"/versions", nil, "Plan.docx", "PK2")
		if code != 201 || out["version"].(map[string]any)["fields"].(map[string]any)["number"] != float64(2) {
			t.Fatalf("new version = %d %v", code, out)
		}
		// ".." never climbs.
		if code, _ := s.uploadFile(t, c, base+"file-uploads", map[string]string{"path": "../x.txt"}, "x.txt", "x"); code != 400 {
			t.Fatalf("a path going up = %d", code)
		}

		// Limits, set by an admin of this Preston.
		if resp, raw := c.request("PUT", "/admin/files", map[string]any{"notebook": 0, "file": 4}); resp.StatusCode != 200 {
			t.Fatalf("PUT /admin/files = %d %s", resp.StatusCode, raw)
		}
		if code, out := s.uploadFile(t, c, base+"file-uploads", nil, "big.txt", "12345"); code != 413 {
			t.Fatalf("past the file limit = %d %v", code, out)
		}
		if code, out := s.uploadFile(t, c, base+"file-uploads", nil, "small.txt", "1234"); code != 201 {
			t.Fatalf("within the file limit = %d %v", code, out)
		}
		resp, raw = c.request("GET", base+"files-usage", nil)
		if resp.StatusCode != 200 || string(raw) != `{"file_limit":4,"notebook_limit":0,"used":22}`+"\n" {
			t.Fatalf("usage = %d %s", resp.StatusCode, raw)
		}
		if resp, raw := c.request("PUT", "/admin/files", map[string]any{"notebook": 23, "file": 0}); resp.StatusCode != 200 {
			t.Fatalf("PUT /admin/files = %d %s", resp.StatusCode, raw)
		}
		if code, out := s.uploadFile(t, c, base+"file-uploads", nil, "two.txt", "12"); code != 413 {
			t.Fatalf("past the notebook's limit = %d %v", code, out)
		}
		if resp, _ := c.request("PUT", "/admin/files", map[string]any{"notebook": -1, "file": 0}); resp.StatusCode != 400 {
			t.Fatalf("a negative limit = %d", resp.StatusCode)
		}
	})
}

// An upload under IDs the device chose, sent again because its answer was
// lost, answers with the rows it made and keeps nothing more, though there
// is no room left. Anything else under those IDs is refused, in one voice.
func TestAnUploadSentAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s, _, dir := nearlyFull(t, d, 64*mb)
		c := s.browser(t)
		s.setup(t, c)
		_, team := c.do("POST", "/notebooks", map[string]string{"name": "Team"})
		_, away := c.do("POST", "/notebooks", map[string]string{"name": "Away"})
		ws, other := team["id"].(string), away["id"].(string)
		dana := s.join(t, c, ws, "dana@example.com", "Dana", "member")
		gus := s.join(t, c, ws, "gus@example.com", "Gus", "guest")
		subnotebook, hidden := c.subnotebook(ws, "Shared"), c.subnotebook(ws, "Hidden")
		if resp, _ := c.do("PUT", "/notebooks/"+ws+"/subnotebooks/"+subnotebook+"/guests/"+gus.userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("share = %d", resp.StatusCode)
		}
		path := "/notebooks/" + ws + "/file-uploads"
		file, version := uuid.NewString(), uuid.NewString()
		under := func(file, version, subnotebook string) map[string]string {
			return map[string]string{"file_id": file, "version_id": version, "subnotebook_id": subnotebook}
		}
		coast := strings.Repeat("the coast ", 300_000) // past the form's allowance
		code, first := s.uploadFile(t, c, path, under(file, version, subnotebook), "Map.png", coast)
		if code != 201 || first["file"].(map[string]any)["id"] != file || first["version"].(map[string]any)["id"] != version {
			t.Fatalf("upload = %d %v", code, first)
		}
		kept, _, _ := stored(dir)
		rows := func() (n int) {
			t.Helper()
			if err := d.QueryRowContext(t.Context(), "SELECT (SELECT COUNT(*) FROM files) + (SELECT COUNT(*) FROM file_versions)").Scan(&n); err != nil {
				t.Fatal(err)
			}
			return n
		}
		if resp, raw := c.request("PUT", "/admin/files", map[string]any{"notebook": len(coast), "file": 0}); resp.StatusCode != 200 {
			t.Fatalf("PUT /admin/files = %d %s", resp.StatusCode, raw)
		}
		code, again := s.uploadFile(t, c, path, under(file, version, subnotebook), "Other name.png", coast)
		if code != 201 || !reflect.DeepEqual(again, first) {
			t.Fatalf("sent again = %d %v", code, again)
		}
		_, usage := c.do("GET", "/notebooks/"+ws+"/files-usage", nil)
		if usage["used"] != float64(len(coast)) {
			t.Errorf("used = %v", usage)
		}
		if resp, raw := c.request("PUT", "/admin/files", map[string]any{"notebook": 0, "file": 0}); resp.StatusCode != 200 {
			t.Fatalf("PUT /admin/files = %d %s", resp.StatusCode, raw)
		}

		// One in the notebook's own files, which another notebook's are not.
		loose, looseVersion := uuid.NewString(), uuid.NewString()
		if code, out := s.uploadFile(t, c, path, under(loose, looseVersion, ""), "Map.png", "sand"); code != 201 {
			t.Fatalf("upload to the notebook = %d %v", code, out)
		}
		kept += 4

		said := map[string]bool{}
		for what, u := range map[string]struct {
			c      *client
			ws     string
			fields map[string]string
			body   string
		}{
			"other bytes":                   {c, ws, under(file, version, subnotebook), coast[:len(coast)-1] + "!"},
			"fewer bytes":                   {c, ws, under(file, version, subnotebook), coast[:100]},
			"more bytes":                    {c, ws, under(file, version, subnotebook), coast + "!"},
			"another person":                {dana, ws, under(file, version, subnotebook), coast},
			"another subnotebook":           {c, ws, under(file, version, hidden), coast},
			"the notebook's own files":      {c, ws, under(file, version, ""), coast},
			"another notebook":              {c, other, under(file, version, ""), coast},
			"another notebook's own files":  {c, other, under(loose, looseVersion, ""), "sand"},
			"another notebook, one of them": {c, other, under(uuid.NewString(), version, ""), coast},
			"a new version ID":              {c, ws, under(file, uuid.NewString(), subnotebook), coast},
			"a new file ID":                 {c, ws, under(uuid.NewString(), version, subnotebook), coast},
			"a guest, another's":            {gus, ws, under(file, version, subnotebook), coast},
		} {
			code, out := s.uploadFile(t, u.c, "/notebooks/"+u.ws+"/file-uploads", u.fields, "Map.png", u.body)
			if code != 409 {
				t.Errorf("%s = %d %v", what, code, out)
			}
			said[fmt.Sprint(out)] = true
		}
		if len(said) != 1 {
			t.Errorf("refused in different words: %v", said)
		}
		for what, f := range map[string]map[string]string{
			"one alone": {"file_id": uuid.NewString()}, "no ID": under("a/b", uuid.NewString(), subnotebook),
			"one Preston works out":           under(ids.Pair(file, version), uuid.NewString(), subnotebook),
			"one worked out, for the version": under(uuid.NewString(), ids.Pair(file, version), subnotebook),
		} {
			if code, out := s.uploadFile(t, c, path, f, "Map.png", "x"); code != 400 {
				t.Errorf("%s = %d %v", what, code, out)
			}
		}
		// A guest without the subnotebook is told that, whatever the IDs.
		_, taken := s.uploadFile(t, gus, path, under(file, version, hidden), "Map.png", "x")
		code, fresh := s.uploadFile(t, gus, path, under(uuid.NewString(), uuid.NewString(), hidden), "Map.png", "x")
		if code < 400 || !reflect.DeepEqual(taken, fresh) {
			t.Errorf("a guest without the subnotebook: %d, %v, %v", code, taken, fresh)
		}
		if n := rows(); n != 4 {
			t.Errorf("%d rows of files and versions, want 4", n)
		}
		if now, _, _ := stored(dir); now != kept {
			t.Errorf("%d bytes kept, want %d", now, kept)
		}

		// Sent many times at once, it is one file too.
		file, version = uuid.NewString(), uuid.NewString()
		var wg sync.WaitGroup
		codes := make([]int, 2)
		for i := range codes {
			wg.Go(func() { codes[i], _ = s.uploadFile(t, c, path, under(file, version, subnotebook), "Map.png", "once") })
		}
		wg.Wait()
		if codes[0] != 201 || codes[1] != 201 || rows() != 6 {
			t.Errorf("at once = %v, %d rows", codes, rows())
		}
		if now, _, _ := stored(dir); now != kept+4 {
			t.Errorf("%d bytes kept, want %d", now, kept+4)
		}
	})
}
