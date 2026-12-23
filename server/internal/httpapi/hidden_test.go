package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Each part of the hidden book says a word that is nowhere else, so that any
// answer with it in tells where it came from.
var hiddenWords = map[authz.Part]string{
	authz.Text: "Quillfish", authz.Talk: "Marginalia", authz.Bible: "Basaltmoth", authz.Notes: "Vellumcrab", authz.Series: "Tidemark", authz.Desk: "Inkwhelk",
}

// secretBook is a private book with a row of every kind, and one person in
// each role the book and its library know.
type secretBook struct {
	s      *testServer
	t      *testing.T
	ws     string
	author *client
	people map[string]*client
	// sees are the parts of the book each person sees.
	sees map[string][]authz.Part
	// rows are the book's, by entity, with the part each is in.
	rows map[string]string
	part map[string]authz.Part
	// open is a book everyone but the guests is in, with rows of its own.
	open map[string]string
}

func newSecretBook(t *testing.T, d *db.DB) *secretBook {
	t.Helper()
	s := newServerOn(t, d)
	owner := s.browser(t)
	s.setup(t, owner)
	_, lib := owner.do("POST", "/libraries", map[string]string{"name": "Harbor Press"})
	b := &secretBook{s: s, t: t, ws: lib["id"].(string), people: map[string]*client{"library owner": owner}}
	join := func(name, role string) *client {
		c := s.join(t, owner, b.ws, name+"@example.com", name, role)
		return c
	}
	b.author = join("Author", "member")
	b.people["library admin"], b.people["member"] = join("Admin", "admin"), join("Mo", "member")
	b.people["guest elsewhere"], b.people["guest nowhere"] = join("Gus", "guest"), join("Lone", "guest")
	for _, role := range []string{"reader", "commenter", "editor"} {
		b.people[role] = join("The-"+role, "guest")
	}
	b.people["member who edits"] = join("Edie", "member")
	outsider := s.browser(t)
	if resp, _ := owner.do("POST", "/libraries", map[string]string{"name": "Elsewhere"}); resp.StatusCode != 201 {
		t.Fatal("another library")
	}
	_, list := owner.doList("GET", "/libraries")
	for _, l := range list {
		if l["name"] == "Elsewhere" {
			outsider = s.join(t, owner, l["id"].(string), "out@example.com", "Out", "member")
		}
	}
	b.people["outsider"] = outsider
	b.sees = map[string][]authz.Part{
		"reader": {authz.Text}, "commenter": {authz.Text, authz.Talk}, "editor": {authz.Text, authz.Talk, authz.Bible, authz.Desk},
		"member who edits": {authz.Text, authz.Talk, authz.Bible, authz.Series, authz.Desk},
	}

	b.open = b.fill(owner, "Open book", map[authz.Part]string{})
	b.rows = b.fill(b.author, "", hiddenWords)
	b.rows["space_link"] = b.author.make(b.ws, "space-links", map[string]any{"space_id": b.open["space"], "project_id": b.rows["project"]})
	b.part = map[string]authz.Part{"project": authz.Text, "section": authz.Text, "series": "", "space": authz.Bible, "space_link": authz.Series, "page": authz.Bible, "page_field": authz.Bible,
		"page_thread": authz.Bible, "page_comment": authz.Bible, "page_attachment": authz.Bible, "page_drawing": authz.Bible, "drawing_shape": authz.Bible,
		"folder": authz.Notes, "file": authz.Notes, "file_version": authz.Notes, "page_file": authz.Bible, "jot": "nobody", "dictionary_word": authz.Bible, "draft": authz.Desk}
	base := "/libraries/" + b.ws + "/projects/"
	put := func(c *client, path string, body any) {
		t.Helper()
		if resp, out := c.do("PUT", base+path, body); resp.StatusCode != 204 {
			t.Fatalf("PUT %s = %d %v", path, resp.StatusCode, out)
		}
	}
	put(owner, b.open["project"]+"/people/"+b.people["guest elsewhere"].userID(), map[string]string{"role": "co_author"})
	put(b.author, b.rows["project"]+"/private", map[string]any{"private": true})
	for _, role := range []string{"reader", "commenter", "editor"} {
		put(b.author, b.rows["project"]+"/people/"+b.people[role].userID(), map[string]string{"role": role})
	}
	put(b.author, b.rows["project"]+"/people/"+b.people["member who edits"].userID(), map[string]string{"role": "editor"})
	if resp, out := b.author.do("POST", base+b.rows["project"]+"/invites", map[string]string{"email": "someone@example.com", "role": "reader"}); resp.StatusCode != 201 {
		t.Fatalf("invite to the book = %d %v", resp.StatusCode, out)
	}
	return b
}

// fill makes a book as c, saying each part's word in it, and returns a row of
// each kind.
func (b *secretBook) fill(c *client, name string, words map[authz.Part]string) map[string]string {
	b.t.Helper()
	say := func(p authz.Part) string { return strings.TrimSpace(name + " " + words[p]) }
	r := map[string]string{}
	r["series"] = c.make(b.ws, "series", map[string]any{"name": "Saga"})
	r["project"] = c.make(b.ws, "projects", map[string]any{"name": say(authz.Text), "type": "novel", "series_id": r["series"], "series_number": strings.TrimSpace("7 " + words[authz.Series])})
	r["section"] = c.make(b.ws, "sections", map[string]any{"project_id": r["project"], "kind": "scene", "title": say(authz.Text), "body": say(authz.Text)})
	r["space"] = c.make(b.ws, "spaces", map[string]any{"project_id": r["project"], "kind": "bible"})
	r["page"] = c.make(b.ws, "pages", map[string]any{"space_id": r["space"], "title": say(authz.Bible), "body": say(authz.Bible)})
	r["page_field"] = c.make(b.ws, "page-fields", map[string]any{"page_id": r["page"], "name": say(authz.Bible), "kind": "short_text", "value": say(authz.Bible)})
	r["page_thread"] = c.make(b.ws, "page-threads", map[string]any{"page_id": r["page"], "quote": say(authz.Bible)})
	r["page_comment"] = c.make(b.ws, "page-comments", map[string]any{"page_id": r["page"], "thread_id": r["page_thread"], "body": say(authz.Bible)})
	r["page_drawing"] = c.make(b.ws, "page-drawings", map[string]any{"page_id": r["page"], "name": say(authz.Bible)})
	r["drawing_shape"] = c.make(b.ws, "drawing-shapes", map[string]any{"page_id": r["page"], "drawing_id": r["page_drawing"], "kind": "rect",
		"text": say(authz.Bible), "box": map[string]any{"x": 1, "y": 1, "w": 9, "h": 9}})
	r["dictionary_word"] = c.make(b.ws, "dictionary-words", map[string]any{"project_id": r["project"], "word": "Word" + words[authz.Bible]})
	r["jot"] = c.make(b.ws, "jots", map[string]any{"project_id": r["project"], "body": say(authz.Notes)})
	r["folder"] = c.make(b.ws, "folders", map[string]any{"project_id": r["project"], "name": say(authz.Notes)})
	r["page_attachment"] = b.s.uploadTo(b.t, c, "/libraries/"+b.ws+"/pages/"+r["page"]+"/attachments")
	code, up := b.s.uploadFile(b.t, c, "/libraries/"+b.ws+"/file-uploads", map[string]string{"project_id": r["project"], "folder_id": r["folder"]}, say(authz.Notes)+".txt", say(authz.Notes))
	if code != 201 {
		b.t.Fatalf("upload = %d %v", code, up)
	}
	r["file"], r["file_version"] = named(up["file"], "id"), named(up["version"], "id")
	r["page_file"] = c.make(b.ws, "page-files", map[string]any{"page_id": r["page"], "file_id": r["file"]})
	r["draft"] = c.make(b.ws, "projects/"+r["project"]+"/drafts", map[string]any{"name": say(authz.Desk), "note": say(authz.Desk)})
	return r
}

// hidden are the book's rows that a person may not learn of.
func (b *secretBook) hidden(who string) map[string]string {
	out := map[string]string{}
	for entity, id := range b.rows {
		if part := b.part[entity]; part != "" && !slices.Contains(b.sees[who], part) {
			out[entity] = id
		}
	}
	// A series is the library's, for its members.
	if who == "outsider" || strings.HasPrefix(who, "guest") || slices.Contains([]string{"reader", "commenter", "editor"}, who) {
		out["series"] = b.rows["series"]
	}
	return out
}

// clean fails the test if an answer says a word or an ID of what is hidden.
// asked is what the question named itself.
func (b *secretBook) clean(who, what, answer, asked string) {
	b.t.Helper()
	for part, word := range hiddenWords {
		if !slices.Contains(b.sees[who], part) && strings.Contains(strings.ToLower(answer), strings.ToLower(word)) {
			b.t.Errorf("%s, %s: says %s: %s", who, what, word, answer)
		}
	}
	for entity, id := range b.hidden(who) {
		// A bible's page says that a file is linked to it, by its ID alone.
		linked := entity == "file" && slices.Contains(b.sees[who], authz.Bible) && strings.Count(answer, id) == strings.Count(answer, b.rows["page_file"])
		if id != asked && !linked && strings.Contains(answer, id) {
			b.t.Errorf("%s, %s: names the %s: %s", who, what, entity, answer)
		}
	}
}

func (b *secretBook) ask(c *client, method, path string, body any) (int, string) {
	b.t.Helper()
	if raw, ok := body.(string); ok { // a file
		resp, out := c.request(method, path, raw, "Content-Type", "multipart/form-data; boundary=x")
		return resp.StatusCode, string(out)
	}
	resp, out := c.request(method, path, body)
	return resp.StatusCode, string(out)
}

const aFile = "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"n.txt\"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--x--\r\n"

// Every endpoint, asked by everyone about each row they may not know of,
// answers in the very words it has for a row that never was; and none says a
// word of the book to anyone it is hidden from.
func TestNoEndpointTellsOfAHiddenBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecretBook(t, d)
		before := b.bookRows()

		var spec struct {
			Paths map[string]map[string]json.RawMessage `json:"paths"`
		}
		if err := json.Unmarshal(openAPI, &spec); err != nil {
			t.Fatal(err)
		}
		byParam := map[string]string{"attachmentId": "page_attachment"}
		collections := map[string]syncer.EntityInfo{}
		for _, e := range syncer.Describe() {
			byParam[strings.ToLower(e.Type[:1])+e.Type[1:]+"Id"] = e.Name
			collections[e.Collection] = e
		}
		params := regexp.MustCompile(`\{(\w+)\}`)
		mo := b.people["member"].userID()
		bodies := map[string]any{
			"PUT people/{userId}": map[string]string{"role": "reader"}, "PUT owner": map[string]string{"userId": mo}, "PUT private": map[string]any{"private": false},
			"POST invites": map[string]string{"email": "new@example.com", "role": "reader"}, "POST attachments": aFile, "POST versions": aFile,
			"POST linked-images": map[string]string{"url": "https://example.com/a.png"}, "POST check-in": map[string]any{},
			"POST drafts": map[string]any{"name": "Mine"}, "POST restore": map[string]any{},
			"POST draft-texts": map[string]any{"texts": []any{map[string]string{"hash": "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881", "text": "x"}}},
		}
		asked := 0
		for path, methods := range spec.Paths {
			names := params.FindAllStringSubmatch(path, -1)
			if len(names) < 2 || names[0][1] != "libraryId" {
				continue
			}
			entity := byParam[names[1][1]]
			if entity == "" || b.rows[entity] == "" {
				if !slices.Contains([]string{"userId", "inviteId", "pageTemplateId", "libraryThemeId"}, names[1][1]) {
					t.Errorf("%s is not tried: nothing hidden for {%s}", path, names[1][1])
				}
				continue
			}
			_, after, _ := strings.Cut(path, "{"+names[1][1]+"}")
			for method := range methods {
				method = strings.ToUpper(method)
				if method == "PARAMETERS" {
					continue
				}
				body := bodies[method+" "+strings.TrimPrefix(after, "/")]
				if method == "PATCH" {
					body = map[string]any{"deleted_at": "2026-12-01T10:00:00Z"}
					if f, ok := patchField(collections[strings.Split(path, "/")[3]]); ok {
						body = map[string]any{f.Name: changed(t, f)}
					}
				}
				for who, c := range b.people {
					id, hidden := b.hidden(who)[entity]
					if !hidden {
						continue
					}
					at := func(id string) string {
						return strings.NewReplacer("{libraryId}", b.ws, "{"+names[1][1]+"}", id, "{userId}", mo).Replace(path)
					}
					random := uuid.NewString()
					code, got := b.ask(c, method, at(id), body)
					wantCode, want := b.ask(c, method, at(random), body)
					asked++
					if code != wantCode || strings.ReplaceAll(got, id, random) != want {
						t.Errorf("%s, %s %s: %d %s; for one that never was: %d %s", who, method, path, code, got, wantCode, want)
					}
					if code < 400 {
						t.Errorf("%s, %s %s: %d %s", who, method, path, code, got)
					}
					b.clean(who, method+" "+path, got, id)
				}
			}
		}
		if asked < 400 {
			t.Errorf("only %d questions were asked", asked)
		}

		// Rows that name one: lists filtered by it, new ones and changed ones,
		// by REST and as a device sends them.
		for _, e := range syncer.Describe() {
			coll := "/libraries/" + b.ws + "/" + e.Collection
			for _, f := range e.Fields {
				if f.Kind != "ref" || b.rows[f.Ref] == "" {
					continue
				}
				for who, c := range b.people {
					id, hidden := b.hidden(who)[f.Ref]
					if !hidden {
						continue
					}
					random := uuid.NewString()
					same := func(what string, ask func(id string) (int, string)) {
						t.Helper()
						code, got := ask(id)
						wantCode, want := ask(random)
						if code != wantCode || strings.ReplaceAll(got, id, random) != want {
							t.Errorf("%s, %s %s.%s: %d %s; for one that never was: %d %s", who, what, e.Name, f.Name, code, got, wantCode, want)
						}
						b.clean(who, what+" "+e.Name+"."+f.Name, got, id)
					}
					// (An editor may ask which pages link to a file they saw linked.)
					if slices.Contains(e.Filters, f.Name) && (e.Name != "page_file" || !slices.Contains(b.sees[who], authz.Bible)) {
						same("list by", func(id string) (int, string) { return b.ask(c, "GET", coll+"?"+f.Name+"="+id, nil) })
					}
					if e.ServerCreated || f.ServerSet {
						continue
					}
					fields := map[string]any{}
					for _, g := range e.Fields {
						if v, ok := sample(t, e, g, b.open, ""); ok {
							fields[g.Name] = v
						}
					}
					if f.Name == "series_id" && e.Name != "project" {
						delete(fields, "project_id")
					}
					same("make with", func(id string) (int, string) {
						with := maps.Clone(fields)
						with[f.Name] = id
						code, got := b.ask(c, "POST", coll, with)
						return code, volatile.ReplaceAllString(got, "~")
					})
					made := uuid.NewString()
					push := func(id string, fields map[string]any) (int, string) {
						o := op("probe", e.Name, id, fields)
						code, got := b.ask(c, "POST", "/libraries/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{o}})
						return code, volatile.ReplaceAllString(got, "~")
					}
					same("push one with", func(id string) (int, string) {
						with := maps.Clone(fields)
						with[f.Name] = id
						return push(made, with)
					})
					if !f.Immutable {
						same("point at", func(id string) (int, string) { return push(b.open[e.Name], map[string]any{f.Name: id}) })
					}
				}
			}
			// The row itself, changed by a device that once knew it.
			id := b.rows[e.Name]
			f, ok := patchField(e)
			if id == "" || !ok {
				continue
			}
			for who, c := range b.people {
				if _, hidden := b.hidden(who)[e.Name]; !hidden {
					continue
				}
				for what, fields := range map[string]map[string]any{"change": {f.Name: changed(t, f)}, "delete": {"deleted_at": "2026-12-01T10:00:00Z"}} {
					answer := func(id string) string {
						_, got := b.ask(c, "POST", "/libraries/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{op("probe", e.Name, id, fields)}})
						return volatile.ReplaceAllString(got, "~")
					}
					random := uuid.NewString()
					if got, want := strings.ReplaceAll(answer(id), id, random), answer(random); got != want {
						t.Errorf("%s, %s %s by a device: %s; for one that never was: %s", who, what, e.Name, got, want)
					}
				}
			}
		}

		// The text itself, which only a device sends, as updates to a live
		// document (AAA= is one with nothing in it).
		for _, doc := range []string{"section", "page"} {
			types := func(c *client, id string) string {
				o := op("probe", doc+"_update", uuid.NewString(), map[string]any{doc + "_id": id, "data": "AAA="})
				_, got := b.ask(c, "POST", "/libraries/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{o}})
				return volatile.ReplaceAllString(got, "~")
			}
			if got := types(b.author, b.rows[doc]); !strings.Contains(got, `"applied"`) {
				t.Errorf("the author types in the %s: %s", doc, got)
			}
			for who, c := range b.people {
				id, hidden := b.hidden(who)[doc]
				if !hidden {
					continue
				}
				random := uuid.NewString()
				got, want := strings.ReplaceAll(types(c, id), id, random), types(c, random)
				if got != want || strings.Contains(got, `"applied"`) {
					t.Errorf("%s types in the %s: %s; in one that never was: %s", who, doc, got, want)
				}
			}
		}

		// What is not asked about a row says nothing of it: every list, the
		// snapshot, the trash, what a person is told about themselves, and
		// what an instance's admin sees.
		for path, methods := range spec.Paths {
			if _, reads := methods["get"]; !reads || strings.Contains(strings.ReplaceAll(path, "{libraryId}", ""), "{") || strings.HasPrefix(path, "/auth") {
				continue
			}
			for who, c := range b.people {
				at := strings.ReplaceAll(path, "{libraryId}", b.ws)
				if strings.Contains(path, "/sync/") {
					at += "?after=0&schema=" + fmt.Sprint(syncer.Schema)
				}
				_, got := b.ask(c, "GET", at, nil)
				b.clean(who, "GET "+path, got, "")
			}
		}

		// And none of it was changed by the asking.
		if after := b.bookRows(); after != before {
			t.Errorf("the book changed:\n%s\n%s", before, after)
		}
	})
}

// volatile is what two answers to the same push differ in.
var volatile = regexp.MustCompile(`"(seq|opId|hlc|createdAt|updatedAt|created_at|updated_at)":("[^"]*"|\d+)|\d{13}-[0-9a-f]{4}-\w+`)

func (b *secretBook) snapshotAt() string {
	return "/libraries/" + b.ws + "/sync/bootstrap?schema=" + fmt.Sprint(syncer.Schema)
}

// bookRows is the hidden book's rows as its author sees them, in one order.
func (b *secretBook) bookRows() string {
	b.t.Helper()
	_, raw := b.author.request("GET", b.snapshotAt(), nil)
	var snap struct{ Rows []syncer.Row }
	if err := json.Unmarshal(raw, &snap); err != nil {
		b.t.Fatal(err)
	}
	var out []string
	for _, r := range snap.Rows {
		if b.rows[r.Entity] == r.ID {
			raw, _ := json.Marshal(r)
			out = append(out, string(raw))
		}
	}
	if len(out) != len(b.rows) {
		b.t.Fatalf("the author sees %d of the book's %d rows", len(out), len(b.rows))
	}
	slices.Sort(out)
	return strings.Join(out, "\n")
}

// What reaches people without their asking: pokes and presence on the socket,
// what a pull brings, notifications and email, and how much room is taken.
func TestNobodyHearsOfWorkInAHiddenBook(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecretBook(t, d)
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		outside := []string{"library owner", "library admin", "member", "guest elsewhere", "guest nowhere"}
		state := func(who, path string) string {
			_, got := b.ask(b.people[who], "GET", path, nil)
			return got
		}
		usage := "/libraries/" + b.ws + "/files-usage"
		run := func() {
			t.Helper()
			for range 5 {
				if _, err := b.s.runner.RunDue(ctx); err != nil {
					t.Fatal(err)
				}
			}
		}
		// What they were told while the library filled is behind them.
		run()
		told := map[string]string{}
		for who := range b.people {
			told[who] = state(who, "/me/notifications")
		}
		room := map[string]string{}
		seq := map[string]string{}
		socks := map[string]*websocket.Conn{}
		epoch := ""
		for _, who := range append([]string{"reader"}, outside...) {
			var snap struct {
				Seq   int64
				Epoch string
			}
			_ = json.Unmarshal([]byte(state(who, b.snapshotAt())), &snap)
			seq[who], epoch = fmt.Sprint(snap.Seq), snap.Epoch
			room[who] = state(who, usage)
			socks[who] = socket(t, ctx, b.s, b.people[who])
			for _, doc := range []string{"section:" + b.rows["section"], "page:" + b.rows["page"], "project:" + b.rows["project"]} {
				sayPresence(t, ctx, socks[who], b.ws, doc, 9, 1, `{"n":"`+strings.Fields(who)[0]+`"}`)
			}
		}
		sent := len(b.s.mail.sent)
		mine := socket(t, ctx, b.s, b.author)
		sayPresence(t, ctx, mine, b.ws, "section:"+b.rows["section"], 1, 1, `{"name":"Author"}`)
		sayPresence(t, ctx, mine, b.ws, "page:"+b.rows["page"], 1, 1, `{"name":"Author"}`)

		// The author writes, uploads and mentions everyone.
		var mentions []string
		for who, c := range b.people {
			mentions = append(mentions, "@["+who+"](user:"+c.userID()+")")
		}
		b.author.make(b.ws, "sections", map[string]any{"project_id": b.rows["project"], "kind": "scene", "title": "Quillfish two"})
		b.author.make(b.ws, "page-comments", map[string]any{"page_id": b.rows["page"], "thread_id": b.rows["page_thread"], "body": strings.Join(mentions, " ") + " Basaltmoth"})
		if code, _ := b.s.uploadFile(t, b.author, "/libraries/"+b.ws+"/file-uploads", map[string]string{"project_id": b.rows["project"]}, "Vellumcrab.txt", strings.Repeat("x", 5000)); code != 201 {
			t.Fatal("upload")
		}
		run()

		for _, who := range outside {
			if got := state(who, "/libraries/"+b.ws+"/sync/changes?schema="+fmt.Sprint(syncer.Schema)+"&epoch="+epoch+"&after="+seq[who]); !strings.Contains(got, `"changes":[]`) {
				t.Errorf("%s pulls %s", who, got)
			}
			if got := state(who, "/me/notifications"); got != told[who] {
				t.Errorf("%s is notified: %s", who, got)
			}
			if got := state(who, usage); got != room[who] {
				t.Errorf("%s sees the room taken go from %s to %s", who, room[who], got)
			}
		}
		if got := state("editor", "/me/notifications"); !strings.Contains(got, `"unread":1`) {
			t.Errorf("the editor, who may see the comment, was not told of the mention: %s", got)
		}
		if got := state("reader", "/me/notifications"); got != told["reader"] {
			t.Errorf("the reader is told of a comment: %s", got)
		}
		for _, m := range b.s.mail.sent[sent:] {
			if !strings.Contains(strings.ToLower(m.To), "the-editor") && !strings.Contains(strings.ToLower(m.To), "edie") {
				t.Errorf("%s was emailed: %s", m.To, m.Subject)
			}
			if strings.Contains(m.To, "the-editor") && strings.Contains(m.Text, "Harbor Press") {
				t.Errorf("a guest's email names the library: %s", m.Text)
			}
		}
		// A public change is what the sockets hear first, and all they hear.
		b.people["library owner"].section(b.ws, b.open["project"], "In the open")
		for _, who := range outside {
			for {
				short, stop := context.WithTimeout(ctx, 700*time.Millisecond)
				_, raw, err := socks[who].Read(short)
				stop()
				if err != nil {
					break
				}
				var m struct {
					Type string
					Seq  int64
				}
				_ = json.Unmarshal(raw, &m)
				if m.Type != "poke" {
					t.Errorf("%s hears %s", who, raw)
				} else if n := changesSince(t, b, who, epoch, seq[who]); n == 0 {
					t.Errorf("%s was poked and there is nothing for them", who)
				}
			}
		}
		// Nobody can be heard by the author from outside either.
		short, stop := context.WithTimeout(ctx, 500*time.Millisecond)
		defer stop()
		for {
			_, raw, err := mine.Read(short)
			if err != nil {
				break
			}
			if strings.Contains(string(raw), `"presence"`) {
				t.Errorf("someone who may not be there is heard in the book: %s", raw)
			}
		}
	})
}

func changesSince(t *testing.T, b *secretBook, who, epoch, seq string) int {
	t.Helper()
	resp, err := b.people[who].http.Get(b.people[who].base + "/libraries/" + b.ws + "/sync/changes?schema=" + fmt.Sprint(syncer.Schema) + "&epoch=" + epoch + "&after=" + seq)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(resp.Body)
	var got struct{ Changes []json.RawMessage }
	if err := json.Unmarshal(raw, &got); err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("%s pulls: %d %s", who, resp.StatusCode, raw)
	}
	return len(got.Changes)
}
