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

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// secret is something in the library with a row of every kind it can have, that
// only some people see. It says a word that is nowhere else, so that any answer
// with it in tells where it came from.
type secret struct {
	name, word string
	rows       map[string]string // by entity
	seen       []string          // by whom, its author aside
}

// secrets are a library with things in it that not everyone sees: a private
// project, a page in the Unfiled of who owns that, and one they took there out of
// a project everyone was in. There is one person in each role that the project
// and the library know.
type secrets struct {
	s      *testServer
	t      *testing.T
	ws     string
	author *client
	people map[string]*client
	list   []secret
	// project are the rows of the private one, and open those of one that every
	// member is in and one of the guests.
	project, open map[string]string
}

func newSecrets(t *testing.T, d *db.DB) *secrets {
	t.Helper()
	s := newServerOn(t, d)
	owner := s.browser(t)
	s.setup(t, owner)
	_, lib := owner.do("POST", "/libraries", map[string]string{"name": "Harbor Press"})
	b := &secrets{s: s, t: t, ws: lib["id"].(string), people: map[string]*client{"library owner": owner}}
	join := func(name, role string) *client { return s.join(t, owner, b.ws, name+"@example.com", name, role) }
	b.author = join("Author", "member")
	b.people["library admin"], b.people["member"] = join("Admin", "admin"), join("Mo", "member")
	b.people["guest elsewhere"], b.people["guest nowhere"] = join("Gus", "guest"), join("Lone", "guest")
	for _, role := range []string{"reader", "commenter", "editor"} {
		b.people[role] = join("The-"+role, "guest")
	}
	b.people["member who edits"] = join("Edie", "member")
	resp, away := owner.do("POST", "/libraries", map[string]string{"name": "Elsewhere"})
	if resp.StatusCode != 201 {
		t.Fatal("another library")
	}
	b.people["outsider"] = s.join(t, owner, away["id"].(string), "out@example.com", "Out", "member")

	base := "/libraries/" + b.ws + "/projects/"
	put := func(c *client, path string, body any) {
		t.Helper()
		if resp, out := c.do("PUT", base+path, body); resp.StatusCode != 204 {
			t.Fatalf("PUT %s = %d %v", path, resp.StatusCode, out)
		}
	}
	b.open = b.fill(owner, "Open", "Open", owner.project(b.ws, "Open"))
	put(owner, b.open["project"]+"/people/"+b.people["guest elsewhere"].userID(), map[string]string{"role": "editor"})
	seen := []string{"reader", "commenter", "editor", "member who edits"}
	b.project = b.fill(b.author, "Quillfish", "Quillfish", b.author.project(b.ws, "Quillfish"))
	put(b.author, b.project["project"]+"/private", map[string]any{"private": true})
	for _, role := range []string{"reader", "commenter", "editor"} {
		put(b.author, b.project["project"]+"/people/"+b.people[role].userID(), map[string]string{"role": role})
	}
	put(b.author, b.project["project"]+"/people/"+b.people["member who edits"].userID(), map[string]string{"role": "editor"})
	if resp, out := b.author.do("POST", base+b.project["project"]+"/invites", map[string]string{"email": "someone@example.com", "role": "reader"}); resp.StatusCode != 201 {
		t.Fatalf("invite to the project = %d %v", resp.StatusCode, out)
	}
	unfiled := b.fill(b.author, "Vellumcrab", "Vellumcrab", "")
	taken := b.fill(b.author, "Basaltmoth", "Openly", b.open["project"])
	if resp, out := b.author.do("POST", "/libraries/"+b.ws+"/page-moves", map[string]any{"page_ids": []string{taken["page"]}}); resp.StatusCode != 200 {
		t.Fatalf("taking a page back = %d %v", resp.StatusCode, out)
	}
	// What stays where it was is no secret.
	for _, entity := range []string{"project", "folder", "file", "file_version", "dictionary_word"} {
		delete(taken, entity)
	}
	b.list = []secret{
		{name: "a private project", word: "Quillfish", rows: b.project, seen: seen},
		{name: "someone's Unfiled", word: "Vellumcrab", rows: unfiled},
		{name: "what someone took back to their Unfiled", word: "Basaltmoth", rows: taken},
	}
	return b
}

// fill puts a row of each kind in a project, or for "" in c's own Unfiled, as c,
// and returns them. What is on the page says a word, and what is about the project
// says another.
func (b *secrets) fill(c *client, word, about, project string) map[string]string {
	b.t.Helper()
	r := map[string]string{}
	var in any
	list := map[string]any{"user_id": c.userID(), "word": about}
	file := map[string]string{}
	label := "Rules"
	if project != "" {
		r["project"], in = project, project
		list = map[string]any{"project_id": project, "word": about}
		r["folder"] = c.make(b.ws, "folders", map[string]any{"project_id": project, "name": about})
		file, label = map[string]string{"project_id": project, "folder_id": r["folder"]}, about
	}
	r["page"] = c.make(b.ws, "pages", map[string]any{"project_id": in, "title": word, "body": word, "aliases": []string{word}})
	r["page_field"] = c.make(b.ws, "page-fields", map[string]any{"page_id": r["page"], "name": word, "kind": "short_text", "value": word})
	r["page_thread"] = c.make(b.ws, "page-threads", map[string]any{"page_id": r["page"], "quote": word})
	r["page_comment"] = c.make(b.ws, "page-comments", map[string]any{"page_id": r["page"], "thread_id": r["page_thread"], "body": word})
	r["page_drawing"] = c.make(b.ws, "page-drawings", map[string]any{"page_id": r["page"], "name": word})
	r["drawing_shape"] = c.make(b.ws, "drawing-shapes", map[string]any{"page_id": r["page"], "drawing_id": r["page_drawing"], "kind": "rect",
		"text": word, "box": map[string]any{"x": 1, "y": 1, "w": 9, "h": 9}})
	r["dictionary_word"] = c.make(b.ws, "dictionary-words", list)
	r["page_attachment"] = b.s.uploadTo(b.t, c, "/libraries/"+b.ws+"/pages/"+r["page"]+"/attachments")
	code, up := b.s.uploadFile(b.t, c, "/libraries/"+b.ws+"/file-uploads", file, label+".txt", label)
	if code != 201 {
		b.t.Fatalf("upload = %d %v", code, up)
	}
	id := named(up["file"], "id")
	r["page_file"] = c.make(b.ws, "page-files", map[string]any{"page_id": r["page"], "file_id": id})
	if project != "" {
		r["file"], r["file_version"] = id, named(up["version"], "id")
	}
	return r
}

// hidden are the rows of one kind that a person may not learn of.
func (b *secrets) hidden(who, entity string) []string {
	var out []string
	for _, x := range b.list {
		if id := x.rows[entity]; id != "" && !slices.Contains(x.seen, who) {
			out = append(out, id)
		}
	}
	return out
}

// clean fails the test if an answer says a word or an ID of what is hidden.
// asked is what the question named itself.
func (b *secrets) clean(who, what, answer, asked string) {
	b.t.Helper()
	for _, x := range b.list {
		if slices.Contains(x.seen, who) {
			continue
		}
		if strings.Contains(strings.ToLower(answer), strings.ToLower(x.word)) {
			b.t.Errorf("%s, %s: says a word of %s: %s", who, what, x.name, answer)
		}
		for entity, id := range x.rows {
			if id != asked && strings.Contains(answer, id) {
				b.t.Errorf("%s, %s: names the %s of %s: %s", who, what, entity, x.name, answer)
			}
		}
	}
}

func (b *secrets) ask(c *client, method, path string, body any) (int, string) {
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
// word of what is hidden from someone to them.
func TestNoEndpointTellsOfWhatIsHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		before := b.secretRows()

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
			"PUT library": map[string]string{"libraryId": b.ws},
		}
		asked := 0
		for path, methods := range spec.Paths {
			names := params.FindAllStringSubmatch(path, -1)
			if len(names) < 2 || names[0][1] != "libraryId" {
				continue
			}
			entity := byParam[names[1][1]]
			if entity == "" || b.project[entity] == "" {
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
					for _, id := range b.hidden(who, entity) {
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
		}
		if asked < 900 {
			t.Errorf("only %d questions were asked", asked)
		}

		// Rows that name one: lists filtered by it, new ones and changed ones,
		// by REST and as a device sends them.
		for _, e := range syncer.Describe() {
			coll := "/libraries/" + b.ws + "/" + e.Collection
			for _, f := range e.Fields {
				if f.Kind != "ref" || b.project[f.Ref] == "" {
					continue
				}
				for who, c := range b.people {
					for _, id := range b.hidden(who, f.Ref) {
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
						if slices.Contains(e.Filters, f.Name) {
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
						if e.Name == "page" || e.Name == "folder" {
							// Which of the two says where is what is asked.
							delete(fields, "project_id")
						}
						same("make with", func(id string) (int, string) {
							with := maps.Clone(fields)
							with[f.Name] = id
							code, got := b.ask(c, "POST", coll, with)
							return code, volatile.ReplaceAllString(got, "~")
						})
						push := func(id string, fields map[string]any) (int, string) {
							o := op("probe", e.Name, id, fields)
							code, got := b.ask(c, "POST", "/libraries/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{o}})
							return code, volatile.ReplaceAllString(got, "~")
						}
						same("push one with", func(id string) (int, string) {
							with := maps.Clone(fields)
							with[f.Name] = id
							made := uuid.NewString()
							code, got := push(made, with)
							return code, strings.ReplaceAll(got, made, "made")
						})
						if !f.Immutable {
							same("point at", func(id string) (int, string) { return push(b.open[e.Name], map[string]any{f.Name: id}) })
						}
					}
				}
			}
			// The row itself, changed by a device that once knew it.
			f, ok := patchField(e)
			if !ok {
				continue
			}
			for who, c := range b.people {
				for _, id := range b.hidden(who, e.Name) {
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
		}

		// Pages moved together, among them one they may not know of, to one, and
		// under one.
		for who, c := range b.people {
			moves := func(what string, body func(id string) map[string]any, ids []string) {
				t.Helper()
				for _, id := range ids {
					random := uuid.NewString()
					code, got := b.ask(c, "POST", "/libraries/"+b.ws+"/page-moves", body(id))
					wantCode, want := b.ask(c, "POST", "/libraries/"+b.ws+"/page-moves", body(random))
					if code != wantCode || strings.ReplaceAll(got, id, random) != want || code < 400 {
						t.Errorf("%s moves %s: %d %s; for one that never was: %d %s", who, what, code, got, wantCode, want)
					}
					b.clean(who, "moves "+what, got, id)
				}
			}
			open := b.open["page"]
			moves("it", func(id string) map[string]any { return map[string]any{"page_ids": []string{id}} }, b.hidden(who, "page"))
			moves("it with another", func(id string) map[string]any {
				return map[string]any{"page_ids": []string{open, id}, "project_id": b.open["project"]}
			}, b.hidden(who, "page"))
			moves("another under it", func(id string) map[string]any { return map[string]any{"page_ids": []string{open}, "parent_id": id} }, b.hidden(who, "page"))
			moves("another into it", func(id string) map[string]any { return map[string]any{"page_ids": []string{open}, "project_id": id} }, b.hidden(who, "project"))
		}

		// The text itself, which only a device sends, as updates to a live
		// document (AAA= is one with nothing in it).
		types := func(c *client, id string) string {
			o := op("probe", "page_update", uuid.NewString(), map[string]any{"page_id": id, "data": "AAA="})
			_, got := b.ask(c, "POST", "/libraries/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{o}})
			return volatile.ReplaceAllString(got, "~")
		}
		for _, x := range b.list {
			if got := types(b.author, x.rows["page"]); !strings.Contains(got, `"applied"`) {
				t.Errorf("the author types in %s: %s", x.name, got)
			}
		}
		for who, c := range b.people {
			for _, id := range b.hidden(who, "page") {
				random := uuid.NewString()
				got, want := strings.ReplaceAll(types(c, id), id, random), types(c, random)
				if got != want || strings.Contains(got, `"applied"`) {
					t.Errorf("%s types in a hidden page: %s; in one that never was: %s", who, got, want)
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
		if after := b.secretRows(); after != before {
			t.Errorf("what was hidden changed:\n%s\n%s", before, after)
		}
	})
}

// volatile is what two answers to the same push differ in.
var volatile = regexp.MustCompile(`"(seq|opId|hlc|createdAt|updatedAt|created_at|updated_at)":("[^"]*"|\d+)|\d{13}-[0-9a-f]{4}-\w+`)

func (b *secrets) snapshotAt() string {
	return "/libraries/" + b.ws + "/sync/bootstrap?schema=" + fmt.Sprint(syncer.Schema)
}

// secretRows are the hidden rows as their author sees them, in one order.
func (b *secrets) secretRows() string {
	b.t.Helper()
	_, raw := b.author.request("GET", b.snapshotAt(), nil)
	var snap struct{ Rows []syncer.Row }
	if err := json.Unmarshal(raw, &snap); err != nil {
		b.t.Fatal(err)
	}
	var out []string
	want := 0
	for _, x := range b.list {
		want += len(x.rows)
		for _, r := range snap.Rows {
			if x.rows[r.Entity] == r.ID {
				raw, _ := json.Marshal(r)
				out = append(out, string(raw))
			}
		}
	}
	if len(out) != want {
		b.t.Fatalf("the author sees %d of the %d hidden rows", len(out), want)
	}
	slices.Sort(out)
	return strings.Join(out, "\n")
}

// What reaches people without their asking: pokes and presence on the socket,
// what a pull brings, notifications and email, and how much room is taken.
func TestNobodyHearsOfWorkInWhatIsHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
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
		for _, who := range outside {
			var snap struct {
				Seq   int64
				Epoch string
			}
			_ = json.Unmarshal([]byte(state(who, b.snapshotAt())), &snap)
			seq[who], epoch = fmt.Sprint(snap.Seq), snap.Epoch
			room[who] = state(who, usage)
			socks[who] = socket(t, ctx, b.s, b.people[who])
			for _, x := range b.list {
				if !slices.Contains(x.seen, who) {
					sayPresence(t, ctx, socks[who], b.ws, "page:"+x.rows["page"], 9, 1, `{"n":"`+strings.Fields(who)[0]+`"}`)
				}
			}
		}
		sent := len(b.s.mail.sent)
		mine := socket(t, ctx, b.s, b.author)
		for _, x := range b.list {
			sayPresence(t, ctx, mine, b.ws, "page:"+x.rows["page"], 1, 1, `{"name":"Author"}`)
		}

		// The author writes, uploads and mentions everyone.
		var mentions []string
		for who, c := range b.people {
			mentions = append(mentions, "@["+who+"](user:"+c.userID()+")")
		}
		b.author.make(b.ws, "pages", map[string]any{"project_id": b.project["project"], "title": "Quillfish two"})
		b.author.make(b.ws, "pages", map[string]any{"title": "Vellumcrab two"})
		for _, x := range b.list {
			b.author.make(b.ws, "page-comments", map[string]any{"page_id": x.rows["page"], "thread_id": x.rows["page_thread"], "body": strings.Join(mentions, " ") + " " + x.word})
		}
		if code, _ := b.s.uploadFile(t, b.author, "/libraries/"+b.ws+"/file-uploads", map[string]string{"project_id": b.project["project"]}, "Quillfish.txt", strings.Repeat("x", 5000)); code != 201 {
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
		for _, who := range []string{"reader", "commenter", "editor", "member who edits"} {
			got := state(who, "/me/notifications")
			if !strings.Contains(got, `"unread":1`) || !strings.Contains(got, "Quillfish") {
				t.Errorf("the %s, who sees the comment, was not told of the mention: %s", who, got)
			}
			b.clean(who, "is notified", got, "")
		}
		for _, m := range b.s.mail.sent[sent:] {
			to := strings.ToLower(m.To)
			if !strings.Contains(to, "the-") && !strings.Contains(to, "edie") || !strings.Contains(m.Text, "Quillfish") {
				t.Errorf("%s was emailed: %s", m.To, m.Subject)
			}
			if strings.Contains(to, "the-") && strings.Contains(m.Text, "Harbor Press") {
				t.Errorf("a guest's email names the library: %s", m.Text)
			}
		}
		// A public change is what the sockets hear first, and all they hear.
		b.people["library owner"].note(b.ws, b.open["project"], "In the open")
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
				t.Errorf("someone who may not be there is heard there: %s", raw)
			}
		}
	})
}

func changesSince(t *testing.T, b *secrets, who, epoch, seq string) int {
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
