package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

// runs reads every page of a list of runs.
func (c *client) runs(path string) []map[string]any {
	c.t.Helper()
	var out []map[string]any
	for after := ""; ; {
		var page struct {
			Items []map[string]any
			Next  string
		}
		if err := json.Unmarshal([]byte(c.say(path+after)), &page); err != nil {
			c.t.Fatal(err)
		}
		out = append(out, page.Items...)
		if page.Next == "" {
			return out
		}
		after = "&after=" + page.Next
	}
}

// under sends something as part of a run that has a name.
func (c *client) under(run, method, path string, body any) (int, map[string]any) {
	c.t.Helper()
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(c.t.Context(), method, c.base+path, strings.NewReader(string(raw)))
	req.Header.Set("Preston-Run", run)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	out := map[string]any{}
	all, _ := io.ReadAll(resp.Body)
	_ = json.Unmarshal(all, &out)
	return resp.StatusCode, out
}

func touches(run map[string]any, note string) bool {
	return slices.ContainsFunc(run["notes"].([]any), func(n any) bool { return named(n, "id") == note })
}

// Whatever an agent calls what it does, its person finds all of it, and takes back all from
// one point on.
func TestARunCannotBeHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		sub := w.owner.subnotebook(w.ws, "Here")
		base := "/notebooks/" + w.ws + "/notes/"
		put := func(title, body string) string {
			return w.owner.make(w.ws, "notes", map[string]any{"title": title, "subnotebook_id": sub, "body": body})
		}
		read := func(id string) any {
			_, r := w.owner.do("GET", base+id, nil)
			return r["body"]
		}
		early, harmed, other := put("Early", "One"), put("Harmed", "Every word"), put("Other", "Zero")
		id, bot := w.s.bot(t, w.owner, "Robin", at(w.ws, sub))
		bots := []*client{bot}
		for range 2 {
			_, made := w.owner.do("POST", "/me/bots/"+id+"/tokens", map[string]any{"name": "Another", "canWrite": true})
			bots = append(bots, w.s.agent(t, made["secret"].(string)))
		}
		bot.under("early", "POST", base+early+"/text", map[string]any{"append": "Two"})
		if code, out := bot.under("bad", "PATCH", base+harmed, map[string]any{"body": ""}); code != 200 {
			t.Fatalf("a write = %d %v", code, out)
		}
		for i := range 90 {
			if code, out := bots[i/30].under(fmt.Sprint("n", i), "POST", base+other+"/text", map[string]any{"append": fmt.Sprint("n", i)}); code != 200 {
				t.Fatalf("write %d = %d %v", i, code, out)
			}
		}
		path := "/me/agent-runs?botId=" + id
		runs := w.owner.runs(path)
		bad := slices.IndexFunc(runs, func(r map[string]any) bool { return touches(r, harmed) })
		if len(runs) != 60 || bad != 58 || !touches(runs[59], early) {
			t.Fatalf("%d runs, the bad one at %d", len(runs), bad)
		}
		since := "/me/agent-runs/" + runs[bad]["id"].(string) + "/undo-since"
		mo := w.s.join(t, w.owner, w.ws, "mo@example.com", "Mo", "admin")
		if resp, _ := mo.do("POST", since, nil); resp.StatusCode != 404 {
			t.Errorf("someone else takes it back: %d", resp.StatusCode)
		}
		undone := 0
		for more := true; more; {
			resp, out := w.owner.do("POST", since, nil)
			if resp.StatusCode != 200 || out["kept"] != 0.0 {
				t.Fatalf("undoing = %d %v", resp.StatusCode, out)
			}
			undone += int(out["runs"].(float64))
			more = out["more"].(bool)
		}
		if undone != 59 || read(harmed) != "Every word" || read(other) != "Zero" || read(early) != "One\n\nTwo" {
			t.Errorf("%d undone: %q, %q, %q", undone, read(harmed), read(other), read(early))
		}
		// What it does next is there to be undone too.
		bot.under("late", "PATCH", base+harmed, map[string]any{"body": "Gone again"})
		if runs := w.owner.runs(path); len(runs) != 61 || !touches(runs[0], harmed) || runs[0]["undoneAt"] != nil {
			t.Errorf("after it: %d runs, the last %v", len(runs), runs[0])
		}
	})
}

// Two runs that took turns in one note go back whole, whichever goes first.
func TestUndoingRunsThatTookTurns(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	sub := w.owner.subnotebook(w.ws, "Here")
	id, bot := w.s.bot(t, w.owner, "Robin", at(w.ws, sub))
	for _, last := range []string{"a", "b"} {
		note := w.owner.make(w.ws, "notes", map[string]any{"title": "Soup", "subnotebook_id": sub, "body": "Leeks"})
		path := "/notebooks/" + w.ws + "/notes/" + note
		bot.under("a"+note, "POST", path+"/text", map[string]any{"append": "Salt"})
		bot.under("b"+note, "POST", path+"/text", map[string]any{"append": "Pepper"})
		bot.under(last+note, "PATCH", path, map[string]any{"icon": "🐟"})
		runs := w.owner.runs("/me/agent-runs?botId=" + id)
		if _, out := w.owner.do("POST", "/me/agent-runs/"+runs[1]["id"].(string)+"/undo-since", nil); out["runs"] != 2.0 || out["kept"] != 0.0 {
			t.Errorf("undone = %v", out)
		}
		if _, r := w.owner.do("GET", path, nil); r["body"] != "Leeks" || r["icon"] != nil && r["icon"] != "" {
			t.Errorf("with %s last: %q %v", last, r["body"], r["icon"])
		}
	}
}

// What is kept for undoing counts as written, so small writes under many names can't fill
// the disk.
func TestWhatIsKeptForUndoingIsBudgeted(t *testing.T) {
	d := dbtest.Open(t)
	w := newTokenWorld(t, d)
	sub := w.owner.subnotebook(w.ws, "Here")
	big := w.owner.make(w.ws, "notes", map[string]any{"title": "Big", "subnotebook_id": sub, "body": strings.Repeat("word and ", 100_000)})
	_, bot := w.s.bot(t, w.owner, "Robin", at(w.ws, sub))
	for i := range 20 {
		code, out := bot.under(fmt.Sprint("n", i), "POST", "/notebooks/"+w.ws+"/notes/"+big+"/text", map[string]any{"append": "y"})
		if code == 429 {
			var kept int64
			if err := d.QueryRowContext(t.Context(), "SELECT SUM(LENGTH(was) + LENGTH(became)) FROM agent_changes").Scan(&kept); err != nil || kept < writeBudget/2 || kept > writeBudget+8<<20 {
				t.Errorf("%d bytes kept, %v", kept, err)
			}
			return
		}
		if code != 200 {
			t.Fatalf("write %d = %d %v", i, code, out)
		}
	}
	t.Error("twenty times 1.8 MB kept, and none refused")
}

// An undo says the same of all that its person doesn't see: gone, changed there or not.
func TestUndoingSaysNothingOfWhatIsHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		person := b.people["member who edits"]
		sub := b.subnotebook["subnotebook"]
		base := "/notebooks/" + b.ws
		note := func(title string) string {
			return b.author.make(b.ws, "notes", map[string]any{"title": title, "subnotebook_id": sub, "body": "a"})
		}
		list := []string{note("One"), note("Two"), note("Three"), note("Four")}
		id, bot := b.s.bot(t, person, "Robin", at(b.ws, sub))
		for _, n := range list {
			if resp, raw := bot.request("PATCH", base+"/notes/"+n, map[string]any{"icon": "🐟"}); resp.StatusCode != 200 {
				t.Fatalf("write = %d %s", resp.StatusCode, raw)
			}
		}
		b.author.do("DELETE", base+"/subnotebooks/"+sub+"/people/"+person.userID(), nil)
		b.author.do("PATCH", base+"/notes/"+list[0], map[string]any{"icon": "🐙"})
		b.author.do("DELETE", base+"/notes/"+list[1], nil)
		if _, err := d.ExecContext(t.Context(), "DELETE FROM notes WHERE id = '"+list[2]+"'"); err != nil {
			t.Fatal(err)
		}
		undo := func(bot string) []any {
			t.Helper()
			resp, run := person.do("POST", "/me/agent-runs/"+person.runs("/me/agent-runs?botId=" + bot)[0]["id"].(string)+"/undo", nil)
			if resp.StatusCode != 200 {
				t.Fatalf("undo = %d %v", resp.StatusCode, run)
			}
			return run["kept"].([]any)
		}
		said := map[string]bool{}
		kept := undo(id)
		for _, k := range kept {
			said[named(k, "why")+"|"+named(k, "name")] = true
		}
		if len(kept) != 4 || len(said) != 1 || !said["It is gone, or you no longer see it.|"] {
			t.Errorf("kept = %v", kept)
		}

		// A template that is used where they can't look goes like any other of theirs.
		id, bot = b.s.bot(t, person, "Wren", at(b.ws, places.Shared))
		used, open := bot.make(b.ws, "note-templates", map[string]any{"name": "Used"}), bot.make(b.ws, "note-templates", map[string]any{"name": "Open"})
		b.author.make(b.ws, "notes", map[string]any{"title": "Hidden", "template_id": used})
		person.make(b.ws, "notes", map[string]any{"title": "Mine", "template_id": open})
		if kept := undo(id); len(kept) != 1 || named(kept[0], "entity") != "note_template" {
			t.Errorf("templates kept = %v", kept)
		}
		if _, r := person.do("GET", base+"/note-templates/"+used, nil); r["deleted_at"] == nil {
			t.Errorf("a template that only a hidden note goes by = %v", r)
		}
	})
}

// A new name that an agent gives a note reaches the links in the notes it was given, and the
// others when a person next names it.
func TestAnAgentRenamesWhereItReaches(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		given, other := w.owner.subnotebook(w.ws, "Given"), w.owner.subnotebook(w.ws, "Other")
		put := func(fields map[string]any) string { return w.owner.make(w.ws, "notes", fields) }
		note := put(map[string]any{"title": "Plans", "subnotebook_id": given})
		see := "See [Plans](/n/x?note=" + note + ")"
		near, far := put(map[string]any{"title": "Near", "subnotebook_id": given, "body": see}), put(map[string]any{"title": "Far", "subnotebook_id": other, "body": see})
		// One that is called by the link it begins with, and one that links to that.
		chain := put(map[string]any{"subnotebook_id": given, "body": "[Plans](/n/x?note=" + note + ")"})
		end := put(map[string]any{"title": "End", "subnotebook_id": other, "body": "On [Plans](/n/x?note=" + chain + ")"})
		id, bot := w.s.bot(t, w.owner, "Robin", at(w.ws, given))
		read := func(id string) string {
			_, r := w.owner.do("GET", "/notebooks/"+w.ws+"/notes/"+id, nil)
			return r["body"].(string)
		}
		check := func(when, inside, outside string) {
			t.Helper()
			for id, name := range map[string]string{near: inside, chain: inside, far: outside, end: outside} {
				if got := read(id); !strings.Contains(got, "["+name+"]") {
					t.Errorf("%s: %q, want %s", when, got, name)
				}
			}
		}
		rename := func(c *client, title string) {
			t.Helper()
			if resp, out := c.do("PATCH", "/notebooks/"+w.ws+"/notes/"+note, map[string]any{"title": title}); resp.StatusCode != 200 {
				t.Fatalf("rename = %d %v", resp.StatusCode, out)
			}
		}
		rename(bot, "By a bot")
		check("an agent's", "By a bot", "Plans")
		runs := w.owner.runs("/me/agent-runs?botId=" + id)
		if touches(runs[0], far) || touches(runs[0], end) {
			t.Errorf("its run = %v", runs[0]["notes"])
		}
		rename(bot, "Again")
		rename(w.owner, "Mine")
		check("a person's after it", "Mine", "Mine")
		rename(w.s.token(t, w.owner, true), "Everywhere")
		check("a token's for everything", "Everywhere", "Everywhere")
	})
}

// A note takes its history along when it moves.
func TestHistoryComesAlong(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	given, other := w.owner.subnotebook(w.ws, "Given"), w.owner.subnotebook(w.ws, "Other")
	base := "/notebooks/" + w.ws
	note := w.owner.make(w.ws, "notes", map[string]any{"title": "H", "subnotebook_id": other, "body": "as it was before"})
	w.owner.do("PATCH", base+"/notes/"+note, map[string]any{"body": "clean"})
	a := w.s.token(t, w.owner, false, at(w.ws, given))
	if resp, _ := a.request("GET", base+"/notes/"+note+"/versions", nil); resp.StatusCode != 404 {
		t.Errorf("before it moves: %d", resp.StatusCode)
	}
	w.owner.do("POST", base+"/note-moves", map[string]any{"note_ids": []string{note}, "subnotebook_id": given})
	if got := a.say(base + "/notes/" + note + "/versions"); !strings.Contains(got, "as it was before") {
		t.Errorf("after: %s", got)
	}
}

// No way of writing a path takes a token where it may not go.
func TestOddPathsLeadNowhere(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	for _, p := range []string{"/notebooks/" + w.ws + "/notes/x%2Fversions/../../invites", "/notebooks/" + w.ws + "%2Fnotes/invites", "/notebooks/" + w.ws + "/notes/%2E%2E%2Finvites",
		"//me/tokens", "/instance/../me/tokens", "/mcp/../me/bots", "/instance%2F..%2Fme%2Ftokens"} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, w.s.URL+"/api/v1"+p, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.URL.RawPath = req.URL.EscapedPath()
		resp, err := w.s.agent(t, w.changer).http.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != 403 && resp.StatusCode != 404 {
			t.Errorf("%s: %d", p, resp.StatusCode)
		}
	}
}

// A bot's name is for those who see its work.
func TestWhoHearsOfABot(t *testing.T) {
	b := newSecrets(t, dbtest.Open(t))
	sub := b.subnotebook["subnotebook"]
	_, bot := b.s.bot(t, b.author, "Secretbot", at(b.ws, sub), at(b.ws, places.Unfiled))
	bot.make(b.ws, "notes", map[string]any{"title": "x", "subnotebook_id": sub})
	bot.make(b.ws, "notes", map[string]any{"title": "x"})
	for who, c := range b.people {
		resp, _ := c.request("GET", "/notebooks/"+b.ws+"/subnotebooks/"+sub, nil)
		for _, p := range []string{"former-members", "people", "members"} {
			if _, raw := c.request("GET", "/notebooks/"+b.ws+"/"+p, nil); resp.StatusCode != 200 && strings.Contains(string(raw), "Secretbot") {
				t.Errorf("%s hears of it in %s", who, p)
			}
		}
	}
}
