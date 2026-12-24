package httpapi

import (
	"cmp"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/mcptools"
	"github.com/locodarwin/preston/server/internal/ratelimit"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// tooled is an agent that uses the tools, over the network.
type tooled struct {
	t *testing.T
	s *mcp.ClientSession
}

func (c *client) tools(t *testing.T) tooled {
	t.Helper()
	s, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(t.Context(),
		&mcp.StreamableClientTransport{Endpoint: c.base + "/mcp", HTTPClient: c.http, DisableStandaloneSSE: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return tooled{t, s}
}

// call gives what a tool says, and whether it did what was asked.
func (a tooled) call(name string, args map[string]any) (string, bool) {
	a.t.Helper()
	r, err := a.s.CallTool(a.t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		a.t.Fatalf("%s %v: %v", name, args, err)
	}
	var said []string
	for _, c := range r.Content {
		said = append(said, c.(*mcp.TextContent).Text)
	}
	return strings.Join(said, "\n"), !r.IsError
}

func (a tooled) do(name string, args map[string]any) (string, map[string]any) {
	a.t.Helper()
	said, ok := a.call(name, args)
	if !ok {
		a.t.Fatalf("%s %v: %s", name, args, said)
	}
	out := map[string]any{}
	if err := json.NewDecoder(strings.NewReader(said)).Decode(&out); err != nil {
		a.t.Fatal(err)
	}
	return said, out
}

func TestAnAgentWorksOnNotes(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	kitchen, garden := w.owner.subnotebook(w.ws, "Kitchen"), w.owner.subnotebook(w.ws, "Garden")
	w.owner.make(w.ws, "note-templates", map[string]any{"name": "Soup", "body": "## Method", "tags": []string{"soup"},
		"fields": []any{map[string]any{"id": "serves", "name": "Serves", "kind": "number"}}})
	a := w.s.agent(t, w.changer).tools(t)

	if said, _ := a.do("list_places", nil); !strings.Contains(said, "Garden") || !strings.Contains(said, "Soup") || !strings.Contains(said, time.Now().Format("2006-")) {
		t.Errorf("places: %s", said)
	}
	_, made := a.do("create_note", map[string]any{"title": "Leek soup", "subnotebook": "kitchen", "template": "Soup", "text": "Cut the leeks.",
		"tags": []string{"winter"}, "fields": map[string]string{"serves": "4", "From": "Gran"}})
	id := made["id"].(string)
	said, got := a.do("read_note", map[string]any{"note": id})
	for _, want := range []string{"## Method\n\nCut the leeks.", `"tags":["soup","winter"]`, `"value":"4"`, `"name":"From"`, "content people wrote", `"subnotebook":"Kitchen"`} {
		if !strings.Contains(said, want) {
			t.Errorf("reading lacks %q: %s", want, said)
		}
	}
	version := got["version"]
	a.do("add_to_note", map[string]any{"note": id, "text": "Boil them."})
	a.do("replace_in_note", map[string]any{"note": id, "find": "the leeks", "with": "three leeks"})
	if said, ok := a.call("replace_in_note", map[string]any{"note": id, "find": "the onions", "with": "x"}); ok {
		t.Errorf("words that aren't there: %s", said)
	}
	if said, ok := a.call("write_note", map[string]any{"note": id, "text": "Gone", "version": version}); ok || !strings.Contains(said, "changed since") {
		t.Errorf("an old version written over: %s", said)
	}
	a.do("update_note", map[string]any{"note": id, "title": "Leek and potato", "add_tags": []string{"#potato"}, "remove_tags": []string{"Soup"}, "pinned": true, "fields": map[string]string{"Serves": "6"}})
	_, said1 := a.do("comment", map[string]any{"note": id, "text": "Salt?", "quote": "three leeks"})
	a.do("comment", map[string]any{"note": id, "text": "Yes.", "thread": said1["thread"]})
	a.do("move_notes", map[string]any{"notes": []string{id}, "subnotebook": "Garden"})
	said, got = a.do("read_note", map[string]any{"note": id})
	for _, want := range []string{"Cut three leeks.\n\nBoil them.", `"title":"Leek and potato"`, `"tags":["winter","potato"]`, `"pinned":true`, `"value":"6"`, "Salt?", "Yes.", `"subnotebook":"Garden"`} {
		if !strings.Contains(said, want) {
			t.Errorf("after the changes, reading lacks %q: %s", want, said)
		}
	}
	a.do("write_note", map[string]any{"note": id, "text": "Anew, with leeks", "version": got["version"]})
	_, under := a.do("create_note", map[string]any{"title": "Stock", "under": id})
	for what, args := range map[string]map[string]any{
		"words": {"words": "anew"}, "a tag": {"tag": "potato"}, "a place": {"subnotebook": garden, "words": "leek"}, "days": {"tag": "winter", "changed_from": "2026-01-01"},
	} {
		if said, _ := a.do("find_notes", args); !strings.Contains(said, id) || strings.Contains(said, under["id"].(string)) {
			t.Errorf("finding by %s: %s", what, said)
		}
	}
	if said, _ := a.do("find_notes", map[string]any{"under": id}); !strings.Contains(said, under["id"].(string)) {
		t.Errorf("notes under one: %s", said)
	}
	seen, next := 0, ""
	for page := 0; page < 9; page++ {
		_, got := a.do("find_notes", map[string]any{"limit": 1, "after": next})
		seen += len(got["notes"].([]any))
		if next, _ = got["next"].(string); next == "" {
			break
		}
	}
	if seen != 2 {
		t.Errorf("%d notes a page at a time, of 2", seen)
	}
	a.do("daily_note", map[string]any{"text": "Watered."})
	if said, _ := a.do("daily_note", nil); !strings.Contains(said, "version") {
		t.Errorf("today: %s", said)
	}
	a.do("delete_notes", map[string]any{"notes": []string{under["id"].(string)}})
	if said, _ := a.do("restore_notes", nil); !strings.Contains(said, "Stock") {
		t.Errorf("the trash: %s", said)
	}
	a.do("restore_notes", map[string]any{"notes": []string{under["id"].(string)}})

	long := w.owner.make(w.ws, "notes", map[string]any{"title": "Long", "subnotebook_id": kitchen, "body": strings.Repeat("word ", 20_000) + "end"})
	said, got = a.do("read_note", map[string]any{"note": long})
	if len(said) > 41_000 {
		t.Errorf("a long note is read %d long", len(said))
	}
	for got["next_offset"] != nil {
		said, got = a.do("read_note", map[string]any{"note": long, "offset": got["next_offset"]})
	}
	if !strings.Contains(said, "word end\n[end of") {
		t.Errorf("the end of a long note: %s", said[len(said)-100:])
	}
}

// Every tool, used by a token for one place on everything its person has elsewhere, says
// and does nothing; and by one that only reads changes nothing.
func TestToolsReachWhatTheTokenDoes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b, given := newAgents(t, d)
		note := given["note"]
		// How each tool may name a note, a place and a word. A new tool is put here.
		uses := map[string]func(note, place, word, template string) []map[string]any{
			"list_places": func(_, _, _, _ string) []map[string]any { return []map[string]any{{}} },
			"find_notes": func(n, p, w, _ string) []map[string]any {
				return []map[string]any{{}, {"words": w}, {"tag": w}, {"under": n}, {"subnotebook": p}, {"subnotebook": w}, {"subnotebook": "unfiled"}, {"notebook": b.ws, "after": b.ws + "/" + n}}
			},
			"read_note": func(n, _, _, _ string) []map[string]any { return []map[string]any{{"note": n}} },
			"create_note": func(n, p, w, tpl string) []map[string]any {
				return []map[string]any{{"title": "x", "under": n}, {"title": "x", "subnotebook": p}, {"title": "x", "subnotebook": w}, {"title": "x"}, {"title": "x", "template": tpl}}
			},
			"add_to_note":     func(n, _, _, _ string) []map[string]any { return []map[string]any{{"note": n, "text": "x"}} },
			"replace_in_note": func(n, _, w, _ string) []map[string]any { return []map[string]any{{"note": n, "find": w, "with": "x"}} },
			"write_note": func(n, _, _, _ string) []map[string]any {
				return []map[string]any{{"note": n, "text": "x", "version": `"1"`}}
			},
			"update_note": func(n, _, _, _ string) []map[string]any {
				return []map[string]any{{"note": n, "title": "x"}, {"note": n, "add_tags": []string{"x"}}, {"note": n, "fields": map[string]string{"x": "x"}}, {"note": n, "pinned": true}}
			},
			"move_notes": func(n, p, _, _ string) []map[string]any {
				return []map[string]any{{"notes": []string{n}, "subnotebook": given["subnotebook"]}, {"notes": []string{note}, "subnotebook": p},
					{"notes": []string{note, n}, "subnotebook": given["subnotebook"]}, {"notes": []string{note}, "under": n}, {"notes": []string{note}, "subnotebook": "unfiled"}}
			},
			"daily_note": func(_, _, _, _ string) []map[string]any { return []map[string]any{{}, {"text": "x"}} },
			"comment": func(n, _, w, _ string) []map[string]any {
				return []map[string]any{{"note": n, "text": "x"}, {"note": n, "text": "x", "quote": w}}
			},
			"delete_notes":  func(n, _, _, _ string) []map[string]any { return []map[string]any{{"notes": []string{n}}} },
			"restore_notes": func(n, _, _, _ string) []map[string]any { return []map[string]any{{"notes": []string{n}}, {}} },
		}
		before := b.secretRows()
		for who, c := range b.people {
			a := c.tools(t)
			list, err := a.s.ListTools(t.Context(), nil)
			if err != nil {
				t.Fatal(err)
			}
			known := maps.Clone(uses)
			for _, tool := range list.Tools {
				use := known[tool.Name]
				delete(known, tool.Name)
				if use == nil {
					t.Errorf("%s is not tried here", tool.Name)
					continue
				}
				for _, x := range b.list {
					never := uuid.NewString()
					as := use(never, never, "neverwas", never)
					row := func(entity string) string { return cmp.Or(x.rows[entity], never) }
					for i, args := range use(row("note"), row("subnotebook"), x.word, row("note_template")) {
						said, ok := a.call(tool.Name, args)
						want, wantOK := a.call(tool.Name, as[i])
						asked := said
						for _, id := range []string{x.rows["note"], x.rows["subnotebook"], x.rows["note_template"]} {
							if id != "" {
								asked = strings.ReplaceAll(asked, id, never)
							}
						}
						asked = strings.ReplaceAll(asked, x.word, "neverwas")
						if ok != wantOK || asked != want {
							t.Errorf("%s, %s %v: %s; for one that never was: %s", who, tool.Name, args, said, want)
						}
						if ok && tool.Annotations != nil && !tool.Annotations.ReadOnlyHint && len(args) > 0 {
							t.Errorf("%s, %s %v was done: %s", who, tool.Name, args, said)
						}
						if ok {
							b.clean(who, tool.Name, said, "")
						}
					}
				}
			}
			for name := range known {
				t.Errorf("there is no tool %s", name)
			}
			if said, ok := a.call("read_note", map[string]any{"note": note}); !ok || !strings.Contains(said, "Givenword") {
				t.Errorf("%s reads what it was given: %s", who, said)
			}
			if said, ok := a.call("add_to_note", map[string]any{"note": note, "text": "Hello"}); !ok {
				t.Errorf("%s adds to it: %s", who, said)
			}
		}
		if after := b.secretRows(); after != before {
			t.Errorf("what is hidden changed: %s, then %s", before, after)
		}

		reads := b.s.token(t, b.author, false).tools(t)
		list, _ := reads.s.ListTools(t.Context(), nil)
		for _, tool := range list.Tools {
			for _, args := range uses[tool.Name](note, given["subnotebook"], "Givenword", uuid.NewString()) {
				if said, ok := reads.call(tool.Name, args); ok && !tool.Annotations.ReadOnlyHint && len(args) > 0 {
					t.Errorf("a token that reads, %s %v: %s", tool.Name, args, said)
				}
			}
		}
	})
}

// Nothing answers at the endpoint without a token, and it never speaks first.
func TestToolsNeedAToken(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	for who, c := range map[string]*client{"nobody": w.s.browser(t), "someone signed in": w.owner} {
		if resp, raw := c.request("POST", "/mcp", map[string]any{}); resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s: %d %s", who, resp.StatusCode, raw)
		}
	}
	if resp, raw := w.s.agent(t, w.changer).request("GET", "/mcp", nil); resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("GET: %d %s", resp.StatusCode, raw)
	}
}

// post sends one body to the endpoint as it is.
func (c *client) post(t *testing.T, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, c.base+"/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	resp, err := c.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(raw)
}

const listTools = `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`

// One message at a time, each counted.
func TestAnAgentIsHeldToTheLimits(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	a := w.s.agent(t, w.reader)
	if code, got := a.post(t, " \n"+listTools); code != 200 || !strings.Contains(got, "find_notes") {
		t.Fatalf("one message = %d %.200s", code, got)
	}
	for _, body := range []string{"[" + listTools + "]", "\n\t [" + strings.Repeat(listTools+",", 4999) + listTools + "]", "[]", "", "  "} {
		if code, got := a.post(t, body); code != 400 || len(got) > 300 {
			t.Errorf("%.20q = %d, %d bytes", body, code, len(got))
		}
	}
	tight := newServerWith(t, dbtest.Open(t), func(d *Deps) { d.APIReadsPerMinute = 1 })
	owner := tight.browser(t)
	tight.setup(t, owner)
	a = tight.token(t, owner, false)
	for i := range 3 {
		if code, got := a.post(t, listTools); code != 200 && i < 2 || code != 429 && i == 2 {
			t.Errorf("message %d with room for 2 = %d %.200s", i+1, code, got)
		}
	}
}

// A bug in what a tool asks for, or in the tool, is an answer and not the end of the server.
func TestAPanicUnderAToolIsAnAnswer(t *testing.T) {
	h := &handlers{log: slog.New(slog.DiscardHandler), apiReads: ratelimit.New(100, 100),
		inside: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte("half an answer"))
			panic("a bug in a handler")
		})}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.Mcp(w, r.WithContext(context.WithValue(r.Context(), authKey{}, &accounts.Authenticated{Token: &sqlitedb.ApiToken{}})))
	}))
	t.Cleanup(s.Close)
	c := &client{t: t, http: &http.Client{Transport: bearer{"x"}}, base: s.URL}
	if code, got := c.post(t, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_places","arguments":{}}}`); code != 200 || !strings.Contains(got, `"isError":true`) || strings.Contains(got, "bug") {
		t.Errorf("= %d %s", code, got)
	}
	resp, err := within{h.inside, h.log}.RoundTrip(httptest.NewRequest(http.MethodGet, "/api/v1/me", nil))
	if err != nil || resp.StatusCode != 500 {
		t.Errorf("a request that panics = %v %v", resp, err)
	}
}

type panics struct{}

func (panics) RoundTrip(*http.Request) (*http.Response, error) { panic("a bug in a tool") }

func TestAPanicInAToolIsAnAnswer(t *testing.T) {
	here, there := mcp.NewInMemoryTransports()
	if _, err := mcptools.Server(mcptools.Options{Server: "http://x.invalid", HTTP: &http.Client{Transport: panics{}}}).Connect(t.Context(), there, nil); err != nil {
		t.Fatal(err)
	}
	c, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(t.Context(), here, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if _, err := c.CallTool(t.Context(), &mcp.CallToolParams{Name: "list_places"}); err == nil || strings.Contains(err.Error(), "bug") {
		t.Errorf("= %v", err)
	}
	if _, err := c.ListTools(t.Context(), nil); err != nil {
		t.Errorf("after it: %v", err)
	}
}
