package httpapi

import (
	"archive/zip"
	"bytes"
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

// secret is something in the notebook with a row of every kind it can have, that
// only some people see. It says a word that is nowhere else, so that any answer
// with it in tells where it came from.
type secret struct {
	name, word string
	rows       map[string]string // by entity
	seen       []string          // by whom, its author aside
}

// secrets are a notebook with things in it that not everyone sees: a private
// subnotebook, a note in the Unfiled of who owns that, and one they took there out of
// a subnotebook everyone was in. There is one person in each role that the subnotebook
// and the notebook know.
type secrets struct {
	s      *testServer
	t      *testing.T
	ws     string
	author *client
	people map[string]*client
	list   []secret
	// subnotebook are the rows of the private one, and open those of one that every
	// member is in and one of the guests.
	subnotebook, open map[string]string
}

func newSecrets(t *testing.T, d *db.DB) *secrets {
	t.Helper()
	// Every endpoint is asked more often than one person's script may.
	s := newServerWith(t, d, func(d *Deps) { d.APIReadsPerMinute, d.APIWritesPerMinute = 100_000, 100_000 })
	owner := s.browser(t)
	s.setup(t, owner)
	_, lib := owner.do("POST", "/notebooks", map[string]string{"name": "Harbor Press"})
	b := &secrets{s: s, t: t, ws: lib["id"].(string), people: map[string]*client{"notebook owner": owner}}
	join := func(name, role string) *client { return s.join(t, owner, b.ws, name+"@example.com", name, role) }
	b.author = join("Author", "member")
	b.people["notebook admin"], b.people["member"] = join("Admin", "admin"), join("Mo", "member")
	b.people["guest elsewhere"], b.people["guest nowhere"] = join("Gus", "guest"), join("Lone", "guest")
	for _, role := range []string{"reader", "commenter", "editor"} {
		b.people[role] = join("The-"+role, "guest")
	}
	b.people["member who edits"] = join("Edie", "member")
	resp, away := owner.do("POST", "/notebooks", map[string]string{"name": "Elsewhere"})
	if resp.StatusCode != 201 {
		t.Fatal("another notebook")
	}
	b.people["outsider"] = s.join(t, owner, away["id"].(string), "out@example.com", "Out", "member")

	base := "/notebooks/" + b.ws + "/subnotebooks/"
	put := func(c *client, path string, body any) {
		t.Helper()
		if resp, out := c.do("PUT", base+path, body); resp.StatusCode != 204 {
			t.Fatalf("PUT %s = %d %v", path, resp.StatusCode, out)
		}
	}
	b.open = b.fill(owner, "Open", "Open", owner.subnotebook(b.ws, "Open"))
	put(owner, b.open["subnotebook"]+"/people/"+b.people["guest elsewhere"].userID(), map[string]string{"role": "editor"})
	seen := []string{"reader", "commenter", "editor", "member who edits"}
	b.subnotebook = b.fill(b.author, "Quillfish", "Quillfish", b.author.subnotebook(b.ws, "Quillfish"))
	put(b.author, b.subnotebook["subnotebook"]+"/private", map[string]any{"private": true})
	for _, role := range []string{"reader", "commenter", "editor"} {
		put(b.author, b.subnotebook["subnotebook"]+"/people/"+b.people[role].userID(), map[string]string{"role": role})
	}
	put(b.author, b.subnotebook["subnotebook"]+"/people/"+b.people["member who edits"].userID(), map[string]string{"role": "editor"})
	if resp, out := b.author.do("POST", base+b.subnotebook["subnotebook"]+"/invites", map[string]string{"email": "someone@example.com", "role": "reader"}); resp.StatusCode != 201 {
		t.Fatalf("invite to the subnotebook = %d %v", resp.StatusCode, out)
	}
	unfiled := b.fill(b.author, "Vellumcrab", "Vellumcrab", "")
	taken := b.fill(b.author, "Basaltmoth", "Openly", b.open["subnotebook"])
	if resp, out := b.author.do("POST", "/notebooks/"+b.ws+"/note-moves", map[string]any{"note_ids": []string{taken["note"]}}); resp.StatusCode != 200 {
		t.Fatalf("taking a note back = %d %v", resp.StatusCode, out)
	}
	// What stays where it was is no secret.
	for _, entity := range []string{"subnotebook", "folder", "file", "file_version", "dictionary_word", "saved_search", "favorite"} {
		delete(taken, entity)
	}
	b.list = []secret{
		{name: "a private subnotebook", word: "Quillfish", rows: b.subnotebook, seen: seen},
		{name: "someone's Unfiled", word: "Vellumcrab", rows: unfiled},
		{name: "what someone took back to their Unfiled", word: "Basaltmoth", rows: taken},
	}
	return b
}

// fill puts a row of each kind in a subnotebook, or for "" in c's own Unfiled, as c,
// and returns them. What is on the note says a word, and what is about the subnotebook
// says another.
func (b *secrets) fill(c *client, word, about, subnotebook string) map[string]string {
	b.t.Helper()
	r := map[string]string{}
	var in any
	list := map[string]any{"user_id": c.userID(), "word": about}
	file := map[string]string{}
	label := "Rules"
	if subnotebook != "" {
		r["subnotebook"], in = subnotebook, subnotebook
		list = map[string]any{"subnotebook_id": subnotebook, "word": about}
		r["folder"] = c.make(b.ws, "folders", map[string]any{"subnotebook_id": subnotebook, "name": about})
		file, label = map[string]string{"subnotebook_id": subnotebook, "folder_id": r["folder"]}, about
	}
	r["note"] = c.make(b.ws, "notes", map[string]any{"subnotebook_id": in, "title": word, "body": word, "aliases": []string{word}, "tags": []string{word, "in/" + word}})
	r["note_field"] = c.make(b.ws, "note-fields", map[string]any{"note_id": r["note"], "name": word, "kind": "short_text", "value": word})
	r["note_thread"] = c.make(b.ws, "note-threads", map[string]any{"note_id": r["note"], "quote": word})
	r["note_comment"] = c.make(b.ws, "note-comments", map[string]any{"note_id": r["note"], "thread_id": r["note_thread"], "body": word})
	r["note_drawing"] = c.make(b.ws, "note-drawings", map[string]any{"note_id": r["note"], "name": word})
	r["drawing_shape"] = c.make(b.ws, "drawing-shapes", map[string]any{"note_id": r["note"], "drawing_id": r["note_drawing"], "kind": "rect",
		"text": word, "box": map[string]any{"x": 1, "y": 1, "w": 9, "h": 9}})
	r["dictionary_word"] = c.make(b.ws, "dictionary-words", list)
	r["saved_search"] = c.make(b.ws, "saved-searches", map[string]any{"name": word, "query": word})
	r["favorite"] = c.make(b.ws, "favorites", map[string]any{"note_id": r["note"]})
	r["note_attachment"] = b.s.uploadTo(b.t, c, "/notebooks/"+b.ws+"/notes/"+r["note"]+"/attachments")
	code, up := b.s.uploadFile(b.t, c, "/notebooks/"+b.ws+"/file-uploads", file, label+".txt", label)
	if code != 201 {
		b.t.Fatalf("upload = %d %v", code, up)
	}
	id := named(up["file"], "id")
	r["note_file"] = c.make(b.ws, "note-files", map[string]any{"note_id": r["note"], "file_id": id})
	if subnotebook != "" {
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
	return resp.StatusCode, unzipped(b.t, out)
}

// unzipped is an answer as text: of a zip, the names of its files and all that is in them.
func unzipped(t *testing.T, raw []byte) string {
	t.Helper()
	if !bytes.HasPrefix(raw, []byte("PK")) {
		return string(raw)
	}
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	for _, f := range z.File {
		out.WriteString(f.Name + "\n")
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(&out, r); err != nil {
			t.Fatal(err)
		}
		_ = r.Close()
	}
	return out.String()
}

const aFile = "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"n.txt\"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--x--\r\n"

// Every endpoint, asked by everyone about each row they may not know of,
// answers in the very words it has for a row that never was; and none says a
// word of what is hidden from someone to them.
func TestNoEndpointTellsOfWhatIsHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		b.askEverything(t, b.people["member"].userID(), 900)
	})
}

// askEverything asks every endpoint about each row that each of the people may not know of.
// mo is someone a role can be given.
func (b *secrets) askEverything(t *testing.T, mo string, least int) {
	before := b.secretRows()

	var spec struct {
		Paths map[string]map[string]json.RawMessage `json:"paths"`
	}
	if err := json.Unmarshal(openAPI, &spec); err != nil {
		t.Fatal(err)
	}
	byParam := map[string]string{"attachmentId": "note_attachment"}
	collections := map[string]syncer.EntityInfo{}
	for _, e := range syncer.Describe() {
		byParam[strings.ToLower(e.Type[:1])+e.Type[1:]+"Id"] = e.Name
		collections[e.Collection] = e
	}
	params := regexp.MustCompile(`\{(\w+)\}`)
	bodies := map[string]any{
		"PUT people/{userId}": map[string]string{"role": "reader"}, "PUT owner": map[string]string{"userId": mo}, "PUT private": map[string]any{"private": false},
		"POST invites": map[string]string{"email": "new@example.com", "role": "reader"}, "POST attachments": aFile, "POST versions": aFile,
		"POST linked-images": map[string]string{"url": "https://example.com/a.png"}, "POST check-in": map[string]any{}, "POST text": map[string]string{"append": "Hi"},
		"PUT notebook": map[string]string{"notebookId": b.ws},
	}
	asked := 0
	for path, methods := range spec.Paths {
		names := params.FindAllStringSubmatch(path, -1)
		if len(names) < 2 || names[0][1] != "notebookId" {
			continue
		}
		entity := byParam[names[1][1]]
		if entity == "" || b.subnotebook[entity] == "" {
			if !slices.Contains([]string{"userId", "inviteId", "noteTemplateId", "notebookThemeId", "day", "importId"}, names[1][1]) {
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
						return strings.NewReplacer("{notebookId}", b.ws, "{"+names[1][1]+"}", id, "{userId}", mo).Replace(path)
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
	if asked < least {
		t.Errorf("only %d questions were asked", asked)
	}

	// Rows that name one: lists filtered by it, new ones and changed ones,
	// by REST and as a device sends them.
	for _, e := range syncer.Describe() {
		coll := "/notebooks/" + b.ws + "/" + e.Collection
		for _, f := range e.Fields {
			if f.Kind != "ref" || b.subnotebook[f.Ref] == "" {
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
					if e.Name == "note" || e.Name == "folder" {
						// Which of the two says where is what is asked.
						delete(fields, "subnotebook_id")
					}
					same("make with", func(id string) (int, string) {
						with := maps.Clone(fields)
						with[f.Name] = id
						code, got := b.ask(c, "POST", coll, with)
						return code, volatile.ReplaceAllString(got, "~")
					})
					push := func(id string, fields map[string]any) (int, string) {
						o := op("probe", e.Name, id, fields)
						code, got := b.ask(c, "POST", "/notebooks/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{o}})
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
						_, got := b.ask(c, "POST", "/notebooks/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{op("probe", e.Name, id, fields)}})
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

	// Notes moved together, among them one they may not know of, to one, and
	// under one.
	for who, c := range b.people {
		moves := func(what string, body func(id string) map[string]any, ids []string) {
			t.Helper()
			for _, id := range ids {
				random := uuid.NewString()
				code, got := b.ask(c, "POST", "/notebooks/"+b.ws+"/note-moves", body(id))
				wantCode, want := b.ask(c, "POST", "/notebooks/"+b.ws+"/note-moves", body(random))
				if code != wantCode || strings.ReplaceAll(got, id, random) != want || code < 400 {
					t.Errorf("%s moves %s: %d %s; for one that never was: %d %s", who, what, code, got, wantCode, want)
				}
				b.clean(who, "moves "+what, got, id)
			}
		}
		open := b.open["note"]
		moves("it", func(id string) map[string]any { return map[string]any{"note_ids": []string{id}} }, b.hidden(who, "note"))
		moves("it with another", func(id string) map[string]any {
			return map[string]any{"note_ids": []string{open, id}, "subnotebook_id": b.open["subnotebook"]}
		}, b.hidden(who, "note"))
		moves("another under it", func(id string) map[string]any { return map[string]any{"note_ids": []string{open}, "parent_id": id} }, b.hidden(who, "note"))
		moves("another into it", func(id string) map[string]any {
			return map[string]any{"note_ids": []string{open}, "subnotebook_id": id}
		}, b.hidden(who, "subnotebook"))
	}

	// A tag that is only on what they may not know of, changed: as one that never was.
	for who, c := range b.people {
		for _, x := range b.list {
			if slices.Contains(x.seen, who) {
				continue
			}
			for _, to := range []any{"other", nil} {
				ask := func(tag string) (int, string) {
					return b.ask(c, "POST", "/notebooks/"+b.ws+"/tag-changes", map[string]any{"tag": tag, "to": to})
				}
				code, got := ask(x.word)
				wantCode, want := ask("neverwas")
				if code != wantCode || got != want {
					t.Errorf("%s changes a tag of %s: %d %s; one that never was: %d %s", who, x.name, code, got, wantCode, want)
				}
			}
		}
	}

	// The text itself, which only a device sends, as updates to a live
	// document (AAA= is one with nothing in it).
	types := func(c *client, id string) string {
		o := op("probe", "note_update", uuid.NewString(), map[string]any{"note_id": id, "data": "AAA="})
		_, got := b.ask(c, "POST", "/notebooks/"+b.ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{o}})
		return volatile.ReplaceAllString(got, "~")
	}
	for _, x := range b.list {
		if x.rows["note"] == "" {
			continue
		}
		if got := types(b.author, x.rows["note"]); !strings.Contains(got, `"applied"`) {
			t.Errorf("the author types in %s: %s", x.name, got)
		}
	}
	for who, c := range b.people {
		for _, id := range b.hidden(who, "note") {
			random := uuid.NewString()
			got, want := strings.ReplaceAll(types(c, id), id, random), types(c, random)
			if got != want || strings.Contains(got, `"applied"`) {
				t.Errorf("%s types in a hidden note: %s; in one that never was: %s", who, got, want)
			}
		}
	}

	// What is not asked about a row says nothing of it: every list, the
	// snapshot, the trash, what a person is told about themselves, and
	// what an instance's admin sees.
	for path, methods := range spec.Paths {
		if _, reads := methods["get"]; !reads || strings.Contains(strings.ReplaceAll(path, "{notebookId}", ""), "{") || strings.HasPrefix(path, "/auth") {
			continue
		}
		for who, c := range b.people {
			at := strings.ReplaceAll(path, "{notebookId}", b.ws)
			if strings.Contains(path, "/sync/") {
				at += "?after=0&schema=" + fmt.Sprint(syncer.Schema)
			}
			if strings.HasSuffix(path, "/export") {
				at += "?history=true"
			}
			_, got := b.ask(c, "GET", at, nil)
			b.clean(who, "GET "+path, got, "")
		}
	}

	// Nor does an export of one they may not know of.
	for who, c := range b.people {
		for param, entity := range map[string]string{"note": "note", "subnotebook": "subnotebook"} {
			for _, id := range b.hidden(who, entity) {
				export := "/notebooks/" + b.ws + "/export?history=true&" + param + "="
				code, got := b.ask(c, "GET", export+id, nil)
				if wantCode, want := b.ask(c, "GET", export+uuid.NewString(), nil); code != wantCode || got != want || code < 400 {
					t.Errorf("%s exports a hidden %s: %d %.200s; one that never was: %d %.200s", who, param, code, got, wantCode, want)
				}
			}
		}
	}

	// And none of it was changed by the asking.
	if after := b.secretRows(); after != before {
		t.Errorf("what was hidden changed:\n%s\n%s", before, after)
	}
}

// volatile is what two answers to the same push differ in.
var volatile = regexp.MustCompile(`"(seq|opId|hlc|createdAt|updatedAt|created_at|updated_at)":("[^"]*"|\d+)|\d{13}-[0-9a-f]{4}-\w+`)

func (b *secrets) snapshotAt() string {
	return "/notebooks/" + b.ws + "/sync/bootstrap?schema=" + fmt.Sprint(syncer.Schema)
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
		outside := []string{"notebook owner", "notebook admin", "member", "guest elsewhere", "guest nowhere"}
		state := func(who, path string) string {
			_, got := b.ask(b.people[who], "GET", path, nil)
			return got
		}
		usage := "/notebooks/" + b.ws + "/files-usage"
		run := func() {
			t.Helper()
			for range 5 {
				if _, err := b.s.runner.RunDue(ctx); err != nil {
					t.Fatal(err)
				}
			}
		}
		// What they were told while the notebook filled is behind them.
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
					sayPresence(t, ctx, socks[who], b.ws, "note:"+x.rows["note"], 9, 1, `{"n":"`+strings.Fields(who)[0]+`"}`)
				}
			}
		}
		sent := len(b.s.mail.sent)
		mine := socket(t, ctx, b.s, b.author)
		for _, x := range b.list {
			sayPresence(t, ctx, mine, b.ws, "note:"+x.rows["note"], 1, 1, `{"name":"Author"}`)
		}

		// The author writes, uploads and mentions everyone.
		var mentions []string
		for who, c := range b.people {
			mentions = append(mentions, "@["+who+"](user:"+c.userID()+")")
		}
		b.author.make(b.ws, "notes", map[string]any{"subnotebook_id": b.subnotebook["subnotebook"], "title": "Quillfish two"})
		b.author.make(b.ws, "notes", map[string]any{"title": "Vellumcrab two"})
		for _, x := range b.list {
			b.author.make(b.ws, "note-comments", map[string]any{"note_id": x.rows["note"], "thread_id": x.rows["note_thread"], "body": strings.Join(mentions, " ") + " " + x.word})
		}
		if code, _ := b.s.uploadFile(t, b.author, "/notebooks/"+b.ws+"/file-uploads", map[string]string{"subnotebook_id": b.subnotebook["subnotebook"]}, "Quillfish.txt", strings.Repeat("x", 5000)); code != 201 {
			t.Fatal("upload")
		}
		run()

		for _, who := range outside {
			if got := state(who, "/notebooks/"+b.ws+"/sync/changes?schema="+fmt.Sprint(syncer.Schema)+"&epoch="+epoch+"&after="+seq[who]); !strings.Contains(got, `"changes":[]`) {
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
				t.Errorf("a guest's email names the notebook: %s", m.Text)
			}
		}
		// A public change is what the sockets hear first, and all they hear.
		b.people["notebook owner"].note(b.ws, b.open["subnotebook"], "In the open")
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
	resp, err := b.people[who].http.Get(b.people[who].base + "/notebooks/" + b.ws + "/sync/changes?schema=" + fmt.Sprint(syncer.Schema) + "&epoch=" + epoch + "&after=" + seq)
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
