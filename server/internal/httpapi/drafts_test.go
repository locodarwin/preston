package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

func textHash(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// A draft made on a device goes up in the steps the app takes: the list, the
// texts that the server asks for, and the list again.
func TestADraftComesFromADevice(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		c := s.browser(t)
		s.setup(t, c)
		_, lib := c.do("POST", "/libraries", map[string]string{"name": "Team"})
		ws := lib["id"].(string)
		book := c.project(ws, "The Lantern")
		scene := c.section(ws, book, "Arrival")
		root := "/libraries/" + ws
		id := uuid.NewString()
		list := map[string]any{"id": id, "name": "Draft 1", "note": "", "made_at": "2026-12-01T10:00:00Z", "user": c.userID(),
			"book": map[string]any{"title": "The Lantern", "subtitle": "", "author": "Ada Vale"},
			"sections": []any{map[string]any{"id": scene, "parent_id": nil, "kind": "scene", "role": "", "title": "Arrival", "synopsis": "",
				"numbered": true, "included": true, "sort_key": "a0", "hash": textHash("She came ashore.")}}}
		drafts := root + "/projects/" + book + "/drafts"

		// Someone else has signed in on the device since.
		list["user"] = uuid.NewString()
		if resp, out := c.do("POST", drafts, list); resp.StatusCode != 409 || out["error"] != "other_user" {
			t.Fatalf("another person's draft = %d %v", resp.StatusCode, out)
		}
		list["user"] = c.userID()
		resp, out := c.do("POST", drafts, list)
		if resp.StatusCode != 409 || out["error"] != "texts_missing" || fmt.Sprint(out["missing"]) != "["+textHash("She came ashore.")+"]" {
			t.Fatalf("a draft whose text is not there = %d %v", resp.StatusCode, out)
		}
		texts := root + "/projects/" + book + "/draft-texts"
		if resp, out := c.do("POST", texts, map[string]any{"texts": []any{}}); resp.StatusCode != 400 {
			t.Fatalf("no texts = %d %v", resp.StatusCode, out)
		}
		if resp, out := c.do("POST", texts, map[string]any{"texts": []any{map[string]string{"hash": textHash("She came ashore."), "text": "She came ashore."}}}); resp.StatusCode != 204 {
			t.Fatalf("its text = %d %v", resp.StatusCode, out)
		}
		resp, out = c.do("POST", drafts, list)
		if resp.StatusCode != 201 || out["id"] != id || out["words"] != float64(3) || out["made_at"] != "2026-12-01T10:00:00Z" {
			t.Fatalf("the draft = %d %v", resp.StatusCode, out)
		}
		if resp, again := c.do("POST", drafts, list); resp.StatusCode != 200 || again["id"] != id {
			t.Fatalf("sent again = %d %v", resp.StatusCode, again)
		}
		resp, sections := c.doList("GET", root+"/drafts/"+id+"/sections")
		if resp.StatusCode != 200 || len(sections) != 1 || sections[0]["title"] != "Arrival" || sections[0]["words"] != float64(3) {
			t.Fatalf("its sections = %d %v", resp.StatusCode, sections)
		}
		for _, q := range []string{"", "?hash=" + textHash("She came ashore.") + "&hash=" + textHash("no")} {
			if resp, got := c.doList("GET", root+"/drafts/"+id+"/texts"+q); resp.StatusCode != 200 || len(got) != 1 || got[0]["text"] != "She came ashore." {
				t.Fatalf("its texts%s = %d %v", q, resp.StatusCode, got)
			}
		}
		if resp, _ := c.doList("GET", root+"/drafts/"+id+"/texts?hash="+strings.Repeat(textHash("a")+"&hash=", 101)+"a"); resp.StatusCode != 400 {
			t.Fatalf("too many texts at once = %d", resp.StatusCode)
		}

		// Restoring it, twice with the same ID as after a lost answer.
		before := uuid.NewString()
		for range 2 {
			if resp, out := c.do("POST", root+"/drafts/"+id+"/restore", map[string]any{"id": before}); resp.StatusCode != 200 || out["id"] != before || out["automatic"] != true {
				t.Fatalf("restore = %d %v", resp.StatusCode, out)
			}
		}
		if _, got := c.do("GET", root+"/sections/"+scene, nil); got["body"] != "She came ashore." {
			t.Errorf("restored, the scene says %v", got["body"])
		}
		if _, got := c.do("GET", root+"/drafts?project_id="+book, nil); len(got["items"].([]any)) != 2 {
			t.Errorf("the drafts are %v", got)
		}
	})
}

// A script with a token that may write makes, reads and restores drafts; one
// that only reads does no more than read; and neither changes what is in one.
func TestDraftsWithAToken(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		root := "/libraries/" + w.ws
		book := w.owner.project(w.ws, "The Lantern")
		w.owner.make(w.ws, "sections", map[string]any{"project_id": book, "kind": "scene", "title": "Arrival", "body": "She came ashore."})
		ask := func(secret, method, path, body string) (int, string) {
			return asToken(t, w.s, secret, method, root+path, body)
		}

		code, body := ask(w.writer, "POST", "/projects/"+book+"/drafts", `{"name":"Draft 1"}`)
		var made struct{ ID string }
		if err := json.Unmarshal([]byte(body), &made); err != nil || code != 201 {
			t.Fatalf("make = %d %s", code, body)
		}
		draft := "/drafts/" + made.ID
		_, was := ask(w.reader, "GET", draft+"/sections", "")
		_, texts := ask(w.reader, "GET", draft+"/texts", "")
		if !strings.Contains(was, "Arrival") || !strings.Contains(texts, "She came ashore.") {
			t.Fatalf("a reading token gets %s %s", was, texts)
		}
		for _, call := range [][3]string{{"POST", "/projects/" + book + "/drafts", `{"name":"Mine"}`}, {"POST", draft + "/restore", `{}`}, {"PATCH", draft, `{"name":"x"}`}, {"DELETE", draft, ""},
			{"POST", "/projects/" + book + "/draft-texts", `{"texts":[{"hash":"` + textHash("x") + `","text":"x"}]}`}} {
			if code, body := ask(w.reader, call[0], call[1], call[2]); code != 403 {
				t.Errorf("a reading token, %s %s = %d %s", call[0], call[1], code, body)
			}
		}
		for _, body := range []string{`{"words":1}`, `{"sections":[]}`, `{"book":{"title":"x","subtitle":"","author":""}}`, `{"made_at":"2020-01-01T00:00:00Z"}`, `{"automatic":true}`, `{"texts":[]}`} {
			if code, got := ask(w.writer, "PATCH", draft, body); code != 400 && code != 403 {
				t.Errorf("PATCH %s = %d %s", body, code, got)
			}
		}
		for _, call := range [][2]string{{"POST", "/drafts"}, {"PUT", draft}, {"POST", draft + "/sections"}, {"PATCH", draft + "/sections"}, {"POST", draft + "/texts"}, {"DELETE", draft + "/texts"}} {
			if code, got := ask(w.writer, call[0], call[1], `{"id":"`+uuid.NewString()+`","project_id":"`+book+`","name":"x"}`); code < 400 {
				t.Errorf("%s %s = %d %s", call[0], call[1], code, got)
			}
		}
		if code, got := ask(w.writer, "POST", draft+"/restore", `{}`); code != 200 {
			t.Errorf("restore = %d %s", code, got)
		}
		if _, now := ask(w.writer, "GET", draft+"/sections", ""); now != was {
			t.Errorf("the draft's sections are %s, and were %s", now, was)
		}
		if _, now := ask(w.writer, "GET", draft+"/texts", ""); now != texts {
			t.Errorf("the draft's texts are %s, and were %s", now, texts)
		}
		var list struct{ Items []struct{ Name string } }
		_, body = ask(w.reader, "GET", "/drafts?project_id="+book, "")
		if err := json.Unmarshal([]byte(body), &list); err != nil || len(list.Items) != 2 ||
			!slices.ContainsFunc(list.Items, func(d struct{ Name string }) bool { return d.Name == "Before restoring “Draft 1”" }) {
			t.Errorf("the drafts are %s", body)
		}
	})
}

// Restoring takes a short request and may write a long book: it is charged for
// what it writes, apart from what its maker types, which is never kept waiting.
func TestRestoresAreChargedForWhatTheyWrite(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		c := s.browser(t)
		s.setup(t, c)
		_, lib := c.do("POST", "/libraries", map[string]string{"name": "Team"})
		root := "/libraries/" + lib["id"].(string)
		book := c.project(lib["id"].(string), "The Lantern")
		scene := c.section(lib["id"].(string), book, "Arrival")
		write := func(body string) int {
			resp, _ := c.do("PATCH", root+"/sections/"+scene, map[string]any{"body": body})
			return resp.StatusCode
		}
		long := strings.TrimSpace(strings.Repeat(strings.Repeat("The harbor lay quiet under rain. ", 30)+"\n\n", 900))
		if got := write(long); got != 200 {
			t.Fatalf("a long scene = %d", got)
		}
		_, draft := c.do("POST", root+"/projects/"+book+"/drafts", map[string]any{"name": "Draft 1"})
		restores := 0
		for {
			if got := write(fmt.Sprintf("Short %d.", restores)); got != 200 {
				t.Fatalf("after %d restores an edit = %d", restores, got)
			}
			resp, out := c.do("POST", root+"/drafts/"+draft["id"].(string)+"/restore", map[string]any{})
			if resp.StatusCode == 429 {
				if resp.Header.Get("Retry-After") == "" || out["error"] != "rate_limited" {
					t.Errorf("refused with %v and no time to wait", out)
				}
				break
			}
			if resp.StatusCode != 200 {
				t.Fatalf("a restore = %d %v", resp.StatusCode, out)
			}
			if restores++; restores > 20 {
				t.Fatalf("%d restores of %d characters each, and no end", restores, len(long))
			}
		}
		if restores < 5 {
			t.Errorf("only %d restores of a long scene are let through", restores)
		}
	})
}
