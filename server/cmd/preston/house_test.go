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

// house is a server with two people's books on it, for the tests of what
// becomes of a data folder: Ana's, which the library shares, and Ben's, which
// is private.
type house struct {
	*killable
	people map[string]*http.Client
	// open and private are the rows of the two books, by entity.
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
	return h.ask(who, "POST", "/libraries/"+h.library+"/"+collection, fields, 201)["id"].(string)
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
	resp, raw, err := h.call(h.people[who], "POST", "/libraries/"+h.library+path, form.FormDataContentType(), &body, &out)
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
	h.library = h.ask("Ana", "POST", "/libraries", map[string]string{"name": "Harbor Press"}, 201)["id"].(string)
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
	join("Ben", "/libraries/"+h.library+"/invites", "member")
	h.open = h.book("Ana", "The Lighthouse")
	h.private = h.book("Ben", "Quillfish")
	h.ask("Ben", "PUT", "/libraries/"+h.library+"/projects/"+h.private["project"]+"/private", map[string]any{"private": true}, 204)
	join("Gus", "/libraries/"+h.library+"/projects/"+h.open["project"]+"/invites", "editor")
	return h
}

// book writes one: chapters and scenes, a story bible, files and notes.
func (h *house) book(who, name string) map[string]string {
	h.t.Helper()
	r := map[string]string{}
	r["series"] = h.make(who, "series", map[string]any{"name": "The Coast"})
	r["project"] = h.make(who, "projects", map[string]any{"name": name, "type": "novel", "series_id": r["series"], "series_number": "2"})
	for c := range 3 {
		chapter := h.make(who, "sections", map[string]any{"project_id": r["project"], "kind": "chapter", "title": fmt.Sprintf("Chapter %d", c+1)})
		for s := range 2 {
			r["section"] = h.make(who, "sections", map[string]any{"project_id": r["project"], "parent_id": chapter, "kind": "scene", "title": fmt.Sprintf("Scene %d", s+1),
				"synopsis": "What happens in it.", "body": name + " begins.\n\n" + strings.Repeat("The *lamp* went out, and the sea was “loud”.\n\n", 20)})
		}
	}
	r["space"] = h.make(who, "spaces", map[string]any{"project_id": r["project"], "kind": "bible"})
	r["page"] = h.make(who, "pages", map[string]any{"space_id": r["space"], "title": "Korrin of " + name, "aliases": []string{"the keeper"}, "body": "Keeps the lamp of " + name + ".\n\n- tired\n- stubborn"})
	under := h.make(who, "pages", map[string]any{"space_id": r["space"], "parent_id": r["page"], "title": "Korrin's boat", "body": "Leaks."})
	r["page_field"] = h.make(who, "page-fields", map[string]any{"page_id": r["page"], "name": "Boat", "kind": "link", "value": under})
	r["page_thread"] = h.make(who, "page-threads", map[string]any{"page_id": r["page"], "quote": "tired"})
	r["page_comment"] = h.make(who, "page-comments", map[string]any{"page_id": r["page"], "thread_id": r["page_thread"], "body": "How tired?"})
	r["page_drawing"] = h.make(who, "page-drawings", map[string]any{"page_id": r["page"], "name": "The tower"})
	r["drawing_shape"] = h.make(who, "drawing-shapes", map[string]any{"page_id": r["page"], "drawing_id": r["page_drawing"], "kind": "rect", "text": "Lamp", "box": map[string]any{"x": 1, "y": 1, "w": 9, "h": 9}})
	r["jot"] = h.make(who, "jots", map[string]any{"project_id": r["project"], "body": "What if " + name + " is the end?"})
	r["dictionary_word"] = h.make(who, "dictionary-words", map[string]any{"project_id": r["project"], "word": "Korrin"})
	r["folder"] = h.make(who, "folders", map[string]any{"project_id": r["project"], "name": "Research"})
	r["page_attachment"] = h.send(who, "/pages/"+r["page"]+"/attachments", "korrin.txt", "A picture of the keeper of "+name, nil)["id"].(string)
	up := h.send(who, "/file-uploads", "tides.txt", "High at noon in "+name, map[string]string{"project_id": r["project"], "folder_id": r["folder"]})
	r["file"], r["file_version"] = up["file"].(map[string]any)["id"].(string), up["version"].(map[string]any)["id"].(string)
	r["page_file"] = h.make(who, "page-files", map[string]any{"page_id": r["page"], "file_id": r["file"]})
	return r
}

// shows is everything the library has for someone, a line each: every row
// with every field, and what each file says.
func (h *house) shows(who string) []string {
	h.t.Helper()
	var snap syncer.Snapshot
	resp, raw, err := h.call(h.people[who], "GET", "/libraries/"+h.library+"/sync/bootstrap?schema="+strconv.Itoa(syncer.Schema), "", nil, &snap)
	if err != nil || resp.StatusCode != 200 {
		h.t.Fatalf("%s opens the library: %v %s", who, err, raw)
	}
	var out []string
	for _, r := range snap.Rows {
		fields, _ := json.Marshal(r.Fields)
		out = append(out, r.Entity+" "+r.ID+" "+string(fields))
		path := map[string]string{"file_version": "file-versions/" + r.ID + "/file", "page_attachment": "attachments/" + r.ID + "/file"}[r.Entity]
		if path == "" {
			continue
		}
		resp, raw, err := h.call(h.people[who], "GET", "/libraries/"+h.library+"/"+path, "", nil, nil)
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
