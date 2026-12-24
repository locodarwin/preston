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
			_, made := owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": writes, "allNotebooks": true})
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
			{writes, "POST", "/tag-changes", `{"tag":"house","to":"home"}`, 200, `{"changed":1,"cannot_change":0,"left":0,"templates":0}`},
			{reads, "GET", "/notes/" + note.ID, "", 200, `"tags":["home/roof","2027"]`},
			{writes, "POST", "/tag-changes", `{"tag":"home","to":null}`, 200, `{"changed":1,"cannot_change":0,"left":0,"templates":0}`},
			{reads, "GET", "/notes/" + note.ID, "", 200, `"tags":["2027"]`},
			{reads, "GET", "/notes/" + note.ID + "/versions", "", 200, `"event":"tagged","added":["home/roof"],"removed":["house/roof"]`},
		} {
			if code, body := asToken(t, s, c.token, c.method, base+c.path, c.body); code != c.code || !strings.Contains(body, c.says) {
				t.Errorf("%s %s %s = %d %s, want %d with %s", c.method, c.path, c.body, code, body, c.code, c.says)
			}
		}
	})
}

// A note made from a template over the API starts with its tags, unless it says its own.
func TestTagsOfATemplateOverTheAPI(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, ws := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		base := "/notebooks/" + ws["id"].(string)
		_, made := owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "allNotebooks": true})
		token := made["secret"].(string)
		code, body := asToken(t, s, token, "POST", base+"/note-templates", `{"name":"Repair","tags":["house","to-do"]}`)
		var template struct{ ID string }
		if err := json.Unmarshal([]byte(body), &template); code != 201 || err != nil || !strings.Contains(body, `"tags":["house","to-do"]`) {
			t.Fatalf("a template with tags = %d %s", code, body)
		}
		for _, c := range []struct {
			method, path, body string
			code               int
			says               string
		}{
			{"POST", "/note-templates", `{"name":"None"}`, 201, `"tags":[]`},
			{"POST", "/note-templates", `{"name":"Bad","tags":["to do"]}`, 400, `"field":"tags"`},
			{"POST", "/notes", `{"title":"Gutter","template_id":"` + template.ID + `"}`, 201, `"tags":["house","to-do"]`},
			{"POST", "/notes", `{"title":"Bare","template_id":"` + template.ID + `","tags":[]}`, 201, `"tags":[]`},
			{"POST", "/notes", `{"title":"Own","template_id":"` + template.ID + `","tags":["roof"]}`, 201, `"tags":["roof"]`},
			{"POST", "/tag-changes", `{"tag":"to-do","to":"later"}`, 200, `{"changed":1,"cannot_change":0,"left":0,"templates":1}`},
			{"GET", "/note-templates/" + template.ID, "", 200, `"tags":["house","later"]`},
			{"PATCH", "/note-templates/" + template.ID, `{"tags":["spare"]}`, 200, `"tags":["spare"]`},
			{"GET", "/tags", "", 200, `{"tag":"house","notes":1,"own":1},{"tag":"later","notes":1,"own":1},{"tag":"roof","notes":1,"own":1},{"tag":"spare","notes":0,"own":0}`},
		} {
			if code, body := asToken(t, s, token, c.method, base+c.path, c.body); code != c.code || !strings.Contains(body, c.says) {
				t.Errorf("%s %s %s = %d %s, want %d with %s", c.method, c.path, c.body, code, body, c.code, c.says)
			}
		}
	})
}
