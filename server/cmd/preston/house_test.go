package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/syncer"
)

// house is a server with two people's notes on it, for the tests of what
// becomes of a data folder: Ana's subnotebook, which the notebook shares, and Ben's,
// which is private. Each has a note in their Unfiled too.
type house struct {
	*killable
	people map[string]*http.Client
	// open and private are the rows of the two subnotebooks, by entity.
	open, private map[string]string
}

var linkToken = regexp.MustCompile(`token=([A-Za-z0-9_-]+)`)

// lastToken is the one in the last link the server logged, which is where
// its email goes too.
func (k *killable) lastToken() string {
	k.t.Helper()
	for range 100 {
		if all := linkToken.FindAllStringSubmatch(k.said(), -1); len(all) > 0 {
			return all[len(all)-1][1]
		}
		time.Sleep(20 * time.Millisecond)
	}
	k.t.Fatalf("no link in the log:\n%s", k.said())
	return ""
}

func browser() *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar, Timeout: 30 * time.Second}
}

// ask sends JSON as someone and wants the status given.
func (h *house) ask(who, method, path string, body any, want int) map[string]any {
	h.t.Helper()
	raw, _ := json.Marshal(body)
	resp, got, err := h.call(h.people[who], method, path, "application/json", bytes.NewReader(raw), nil)
	if err != nil || resp.StatusCode != want {
		h.t.Fatalf("%s: %s %s: %v %s, want %d", who, method, path, err, got, want)
	}
	var out map[string]any
	_ = json.Unmarshal(got, &out)
	return out
}

func (h *house) make(who, collection string, fields map[string]any) string {
	h.t.Helper()
	return h.ask(who, "POST", "/notebooks/"+h.notebook+"/"+collection, fields, 201)["id"].(string)
}

func (h *house) send(who, path, name, text string, fields map[string]string) map[string]any {
	h.t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for k, v := range fields {
		_ = form.WriteField(k, v)
	}
	part, _ := form.CreateFormFile("file", name)
	_, _ = io.WriteString(part, text)
	_ = form.Close()
	var out map[string]any
	resp, raw, err := h.call(h.people[who], "POST", "/notebooks/"+h.notebook+path, form.FormDataContentType(), &body, &out)
	if err != nil || resp.StatusCode != 201 {
		h.t.Fatalf("%s sends %s: %v %s", who, name, err, raw)
	}
	return out
}

// newHouse starts a server on dir and fills it.
func newHouse(t *testing.T, dir, url string) *house {
	t.Helper()
	k := newKillable(t, dir)
	k.shared = true
	if strings.HasPrefix(url, "postgres") {
		k.url = url
	}
	if err := k.start(); err != nil {
		t.Fatal(err)
	}
	h := &house{killable: k, people: map[string]*http.Client{"Ana": browser(), "Ben": browser(), "Gus": browser()}}
	h.ask("Ana", "POST", "/auth/setup", map[string]string{"token": h.lastToken(), "name": "Ana", "email": "ana@example.com"}, 200)
	h.notebook = h.ask("Ana", "POST", "/notebooks", map[string]string{"name": "Harbor Press"}, 201)["id"].(string)
	join := func(who, invites, role string) {
		t.Helper()
		before := h.lastToken()
		h.ask("Ana", "POST", invites, map[string]string{"email": strings.ToLower(who) + "@example.com", "role": role}, 201)
		token := h.lastToken()
		for n := 0; token == before && n < 100; n++ {
			time.Sleep(20 * time.Millisecond)
			token = h.lastToken()
		}
		h.ask(who, "POST", "/invites/accept", map[string]string{"token": token, "name": who}, 200)
	}
	join("Ben", "/notebooks/"+h.notebook+"/invites", "member")
	h.open = h.notes("Ana", "The Lighthouse")
	h.private = h.notes("Ben", "Quillfish")
	h.ask("Ben", "PUT", "/notebooks/"+h.notebook+"/subnotebooks/"+h.private["subnotebook"]+"/private", map[string]any{"private": true}, 204)
	join("Gus", "/notebooks/"+h.notebook+"/subnotebooks/"+h.open["subnotebook"]+"/invites", "editor")
	return h
}

// notes writes a subnotebook of them, with everything a note can have: notes under
// notes, fields, comments, drawings and files. One more is in the person's
// Unfiled, and says so.
func (h *house) notes(who, name string) map[string]string {
	h.t.Helper()
	r := map[string]string{}
	r["subnotebook"] = h.make(who, "subnotebooks", map[string]any{"name": name})
	for p := range 3 {
		over := h.make(who, "notes", map[string]any{"subnotebook_id": r["subnotebook"], "title": fmt.Sprintf("Week %d", p+1)})
		for d := range 2 {
			r["day"] = h.make(who, "notes", map[string]any{"subnotebook_id": r["subnotebook"], "parent_id": over, "title": fmt.Sprintf("Day %d", d+1),
				"body": name + " begins.\n\n" + strings.Repeat("The *lamp* went out, and the sea was “loud”.\n\n", 20)})
		}
	}
	r["note"] = h.make(who, "notes", map[string]any{"subnotebook_id": r["subnotebook"], "title": "Korrin of " + name, "aliases": []string{"the keeper"}, "tags": []string{"lamp/" + strings.ReplaceAll(name, " ", "-")}, "body": "Keeps the lamp of " + name + ".\n\n- tired\n- stubborn"})
	under := h.make(who, "notes", map[string]any{"subnotebook_id": r["subnotebook"], "parent_id": r["note"], "title": "Korrin's boat", "body": "Leaks."})
	r["note_field"] = h.make(who, "note-fields", map[string]any{"note_id": r["note"], "name": "Boat", "kind": "link", "value": under})
	r["note_thread"] = h.make(who, "note-threads", map[string]any{"note_id": r["note"], "quote": "tired"})
	r["note_comment"] = h.make(who, "note-comments", map[string]any{"note_id": r["note"], "thread_id": r["note_thread"], "body": "How tired?"})
	r["note_drawing"] = h.make(who, "note-drawings", map[string]any{"note_id": r["note"], "name": "The tower"})
	r["drawing_shape"] = h.make(who, "drawing-shapes", map[string]any{"note_id": r["note"], "drawing_id": r["note_drawing"], "kind": "rect", "text": "Lamp", "box": map[string]any{"x": 1, "y": 1, "w": 9, "h": 9}})
	r["dictionary_word"] = h.make(who, "dictionary-words", map[string]any{"subnotebook_id": r["subnotebook"], "word": "Korrin"})
	r["saved_search"] = h.make(who, "saved-searches", map[string]any{"name": "Lamps", "query": "lamp -oil", "filters": []any{map[string]any{"kind": "in", "id": r["subnotebook"]}}})
	r["folder"] = h.make(who, "folders", map[string]any{"subnotebook_id": r["subnotebook"], "name": "Research"})
	r["note_attachment"] = h.send(who, "/notes/"+r["note"]+"/attachments", "korrin.txt", "A picture of the keeper of "+name, nil)["id"].(string)
	up := h.send(who, "/file-uploads", "tides.txt", "High at noon in "+name, map[string]string{"subnotebook_id": r["subnotebook"], "folder_id": r["folder"]})
	r["file"], r["file_version"] = up["file"].(map[string]any)["id"].(string), up["version"].(map[string]any)["id"].(string)
	r["note_file"] = h.make(who, "note-files", map[string]any{"note_id": r["note"], "file_id": r["file"]})
	r["unfiled"] = h.make(who, "notes", map[string]any{"unfiled_by": h.ask(who, "GET", "/me", nil, 200)["id"], "title": "", "body": "Only " + who + " reads this."})
	h.send(who, "/notes/"+r["unfiled"]+"/attachments", "slip.txt", "A slip of only "+who+"'s", nil)
	return r
}

// shows is everything the notebook has for someone, a line each: every row
// with every field, and what each file says.
func (h *house) shows(who string) []string {
	h.t.Helper()
	var snap syncer.Snapshot
	resp, raw, err := h.call(h.people[who], "GET", "/notebooks/"+h.notebook+"/sync/bootstrap?schema="+strconv.Itoa(syncer.Schema), "", nil, &snap)
	if err != nil || resp.StatusCode != 200 {
		h.t.Fatalf("%s opens the notebook: %v %s", who, err, raw)
	}
	var out []string
	for _, r := range snap.Rows {
		fields, _ := json.Marshal(r.Fields)
		out = append(out, r.Entity+" "+r.ID+" "+string(fields))
		path := map[string]string{"file_version": "file-versions/" + r.ID + "/file", "note_attachment": "attachments/" + r.ID + "/file"}[r.Entity]
		if path == "" {
			continue
		}
		resp, raw, err := h.call(h.people[who], "GET", "/notebooks/"+h.notebook+"/"+path, "", nil, nil)
		if err != nil {
			h.t.Fatalf("%s opens %s: %v", who, path, err)
		}
		// A deleted file's version is a row still, and doesn't open.
		out = append(out, fmt.Sprintf("%s %s says %d %s", r.Entity, r.ID, resp.StatusCode, raw))
	}
	slices.Sort(out)
	return out
}

func (h *house) all() map[string][]string {
	h.t.Helper()
	out := map[string][]string{}
	for who := range h.people {
		out[who] = h.shows(who)
	}
	return out
}

// same fails the test where someone is not shown what they were.
func (h *house) same(when string, was map[string][]string) {
	h.t.Helper()
	for who, is := range h.all() {
		for _, line := range was[who] {
			if !slices.Contains(is, line) {
				h.t.Errorf("%s, %s no longer has %.300s", when, who, line)
			}
		}
		for _, line := range is {
			if !slices.Contains(was[who], line) {
				h.t.Errorf("%s, %s has %.300s", when, who, line)
			}
		}
	}
}
