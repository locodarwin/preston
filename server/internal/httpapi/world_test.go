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

// tokenWorld is a library with a token that can write and one that can only
// read.
type tokenWorld struct {
	s              *testServer
	owner          *client
	ws             string
	writer, reader string
}

func newTokenWorld(t *testing.T, d *db.DB) tokenWorld {
	t.Helper()
	s := newServerOn(t, d)
	owner := s.browser(t)
	s.setup(t, owner)
	_, ws := owner.do("POST", "/libraries", map[string]string{"name": "Team"})
	w := tokenWorld{s: s, owner: owner, ws: ws["id"].(string)}
	for _, tok := range []struct {
		into  *string
		write bool
	}{{&w.writer, true}, {&w.reader, false}} {
		resp, made := owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": tok.write, "libraryId": w.ws})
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
	resp, row := c.do("POST", "/libraries/"+ws+"/"+collection, fields)
	if resp.StatusCode != 201 {
		c.t.Fatalf("POST %s = %d %v", collection, resp.StatusCode, row)
	}
	return row["id"].(string)
}

// project makes a novel, and section a scene in one.
func (c *client) project(ws, name string) string {
	c.t.Helper()
	return c.make(ws, "projects", map[string]any{"name": name, "type": "novel"})
}

func (c *client) section(ws, project, title string) string {
	c.t.Helper()
	return c.make(ws, "sections", map[string]any{"project_id": project, "kind": "scene", "title": title})
}

// biblePage makes a page in the bible of a project, or of a series of the
// library's when project is "", making those too if there are none.
func (c *client) biblePage(ws, project, title string) string {
	c.t.Helper()
	owner := map[string]any{"kind": "bible", "project_id": project}
	if project == "" {
		resp, list := c.do("GET", "/libraries/"+ws+"/series", nil)
		if resp.StatusCode != 200 {
			c.t.Fatalf("GET series = %d", resp.StatusCode)
		}
		var series string
		if items := list["items"].([]any); len(items) > 0 {
			series = items[0].(map[string]any)["id"].(string)
		} else {
			series = c.make(ws, "series", map[string]any{"name": "Saga"})
		}
		owner = map[string]any{"kind": "bible", "series_id": series}
	}
	resp, space := c.do("POST", "/libraries/"+ws+"/spaces", owner)
	if resp.StatusCode != 201 && resp.StatusCode != 200 {
		c.t.Fatalf("POST spaces = %d %v", resp.StatusCode, space)
	}
	return c.make(ws, "pages", map[string]any{"space_id": space["id"], "title": title})
}

// besidesTemplates is a bootstrap's rows without the page templates every
// library starts with.
func besidesTemplates(snap map[string]any) []any {
	return slices.DeleteFunc(slices.Clone(snap["rows"].([]any)), func(r any) bool {
		return r.(map[string]any)["entity"] == "page_template"
	})
}

// op is one change as a device pushes it.
func op(node, entity, id string, fields map[string]any) map[string]any {
	return map[string]any{"opId": uuid.NewString(), "entity": entity, "id": id, "hlc": hlcNow(node), "fields": fields}
}

// push sends changes as a device does, and wants each applied.
func (c *client) push(ws string, ops ...map[string]any) map[string]any {
	c.t.Helper()
	resp, body := c.do("POST", "/libraries/"+ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": ops})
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
