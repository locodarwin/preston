package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// tokenCall sends a request as a script would, with extra headers, and reads
// its JSON answer.
func tokenCall(t *testing.T, s *testServer, secret, method, path, body string, headers map[string]string) (int, map[string]any) {
	t.Helper()
	req, err := http.NewRequest(method, s.URL+"/api/v1"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(resp.Body)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

// tokenWorld is a notebook with a token that can write and one that can only
// read.
type tokenWorld struct {
	s               *testServer
	owner           *client
	ws              string
	changer, reader string
}

func newTokenWorld(t *testing.T, d *db.DB) tokenWorld {
	t.Helper()
	s := newServerOn(t, d)
	owner := s.browser(t)
	s.setup(t, owner)
	_, ws := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
	w := tokenWorld{s: s, owner: owner, ws: ws["id"].(string)}
	for _, tok := range []struct {
		into  *string
		write bool
	}{{&w.changer, true}, {&w.reader, false}} {
		resp, made := owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": tok.write, "notebookId": w.ws})
		if resp.StatusCode != 201 {
			t.Fatalf("token = %d %v", resp.StatusCode, made)
		}
		*tok.into = made["secret"].(string)
	}
	return w
}

// make creates a row through REST and returns its ID.
func (c *client) make(ws, collection string, fields map[string]any) string {
	c.t.Helper()
	resp, row := c.do("POST", "/notebooks/"+ws+"/"+collection, fields)
	if resp.StatusCode != 201 {
		c.t.Fatalf("POST %s = %d %v", collection, resp.StatusCode, row)
	}
	return row["id"].(string)
}

// subnotebook makes a subnotebook, and note a note in one, or for "" in one that every
// member is in and no guest.
func (c *client) subnotebook(ws, name string) string {
	c.t.Helper()
	return c.make(ws, "subnotebooks", map[string]any{"name": name})
}

func (c *client) note(ws, subnotebook, title string) string {
	c.t.Helper()
	if subnotebook == "" {
		const everyones = "Everyone's"
		_, list := c.do("GET", "/notebooks/"+ws+"/subnotebooks", nil)
		for _, p := range list["items"].([]any) {
			if named(p, "name") == everyones {
				subnotebook = named(p, "id")
			}
		}
		if subnotebook == "" {
			subnotebook = c.subnotebook(ws, everyones)
		}
	}
	return c.make(ws, "notes", map[string]any{"subnotebook_id": subnotebook, "title": title})
}

// besidesTemplates is a bootstrap's rows without the note templates every
// notebook starts with.
func besidesTemplates(snap map[string]any) []any {
	return slices.DeleteFunc(slices.Clone(snap["rows"].([]any)), func(r any) bool {
		return r.(map[string]any)["entity"] == "note_template"
	})
}

// op is one change as a device pushes it.
func op(node, entity, id string, fields map[string]any) map[string]any {
	return map[string]any{"opId": uuid.NewString(), "entity": entity, "id": id, "hlc": hlcNow(node), "fields": fields}
}

// push sends changes as a device does, and wants each applied.
func (c *client) push(ws string, ops ...map[string]any) map[string]any {
	c.t.Helper()
	resp, body := c.do("POST", "/notebooks/"+ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": ops})
	if resp.StatusCode != 200 {
		c.t.Fatalf("push = %d %v", resp.StatusCode, body)
	}
	for _, r := range body["results"].([]any) {
		if status := r.(map[string]any)["status"]; status != "applied" {
			c.t.Fatalf("push: %v", r)
		}
	}
	return body
}

// named is a value inside an object of an answer, as text.
func named(v any, key string) string {
	m, _ := v.(map[string]any)
	s, _ := m[key].(string)
	return s
}
