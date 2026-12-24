package httpapi

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// Tags as a script reads and changes them, with its token.
func TestTagsOverTheAPI(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, ws := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		base := "/notebooks/" + ws["id"].(string)
		token := func(writes bool) string {
			_, made := owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": writes})
			return made["secret"].(string)
		}
		reads, writes := token(false), token(true)

		code, body := asToken(t, s, writes, "POST", base+"/notes", `{"title":"Tides","tags":["house/roof","2027"]}`)
		var note struct {
			ID   string
			Tags []string
		}
		if err := json.Unmarshal([]byte(body), &note); code != 201 || err != nil || strings.Join(note.Tags, " ") != "house/roof 2027" {
			t.Fatalf("a note with tags = %d %s", code, body)
		}
		if code, body = asToken(t, s, writes, "POST", base+"/notes", `{"title":"None"}`); code != 201 || !strings.Contains(body, `"tags":[]`) {
			t.Errorf("a note without = %d %s", code, body)
		}
		if code, body = asToken(t, s, writes, "PATCH", base+"/notes/"+note.ID, `{"tags":["two words"]}`); code != 400 || !strings.Contains(body, `"field":"tags"`) {
			t.Errorf("a bad tag = %d %s", code, body)
		}
		const all = `{"items":[{"tag":"2027","notes":1,"own":1},{"tag":"house","notes":1,"own":0},{"tag":"house/roof","notes":1,"own":1}]}`
		if code, body = asToken(t, s, reads, "GET", base+"/tags", ""); code != 200 || strings.TrimSpace(body) != all {
			t.Errorf("the tags = %d %s", code, body)
		}

		for _, c := range []struct {
			token, method, path, body string
			code                      int
			says                      string
		}{
			{reads, "POST", "/tag-changes", `{"tag":"house","to":"home"}`, 403, "read only"},
			{writes, "GET", "/tag-changes", "", 403, "token_not_allowed"},
			{writes, "POST", "/tags", `{}`, 403, "token_not_allowed"},
			{writes, "GET", "/tags/house", "", 403, "token_not_allowed"},
			// To take a tag off everything is said, not left out.
			{writes, "POST", "/tag-changes", `{"tag":"house"}`, 400, `"field":"to"`},
			{writes, "POST", "/tag-changes", `{"tag":"house","to":""}`, 400, `"field":"to"`},
			{writes, "POST", "/tag-changes", `{"tag":"house","to":"house/old"}`, 400, "inside itself"},
			{writes, "POST", "/tag-changes", `{"tag":"","to":null}`, 400, `"field":"tag"`},
			{writes, "POST", "/tag-changes", `{"tag":"house","to":"home"}`, 200, `{"changed":1,"cannot_change":0,"left":0}`},
			{reads, "GET", "/notes/" + note.ID, "", 200, `"tags":["home/roof","2027"]`},
			{writes, "POST", "/tag-changes", `{"tag":"home","to":null}`, 200, `{"changed":1,"cannot_change":0,"left":0}`},
			{reads, "GET", "/notes/" + note.ID, "", 200, `"tags":["2027"]`},
			{reads, "GET", "/notes/" + note.ID + "/versions", "", 200, `"event":"tagged","added":["home/roof"],"removed":["house/roof"]`},
		} {
			if code, body := asToken(t, s, c.token, c.method, base+c.path, c.body); code != c.code || !strings.Contains(body, c.says) {
				t.Errorf("%s %s %s = %d %s, want %d with %s", c.method, c.path, c.body, code, body, c.code, c.says)
			}
		}
	})
}
