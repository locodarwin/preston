package httpapi

import (
	"fmt"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

func (c *client) list(path string) []map[string]any {
	c.t.Helper()
	resp, out := c.doList("GET", path)
	if resp.StatusCode != 200 {
		c.t.Fatalf("GET %s = %d", path, resp.StatusCode)
	}
	return out
}

func (c *client) say(path string) string {
	c.t.Helper()
	resp, raw := c.request("GET", path, nil)
	if resp.StatusCode != 200 {
		c.t.Fatalf("GET %s = %d %s", path, resp.StatusCode, raw)
	}
	return string(raw)
}

// A bot starts with nothing, works under its own name where its person ticked, and stops at
// once when it is switched off.
func TestABotWorksUnderItsName(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		mo := w.s.join(t, w.owner, w.ws, "mo@example.com", "Mo", "member")
		sub := w.owner.subnotebook(w.ws, "Kitchen")
		base := "/notebooks/" + w.ws
		note := w.owner.make(w.ws, "notes", map[string]any{"title": "Soup", "body": "Leeks", "subnotebook_id": sub})
		id, bot := w.s.bot(t, w.owner, "Robin")
		if got := bot.say("/notebooks"); got != "[]\n" {
			t.Errorf("a new bot reaches %s", got)
		}
		if resp, _ := bot.do("GET", base+"/notes/"+note, nil); resp.StatusCode != 403 {
			t.Errorf("a new bot reads a note: %d", resp.StatusCode)
		}
		w.owner.do("PATCH", "/me/bots/"+id, map[string]any{"places": []any{at(w.ws, sub), at(w.ws, "unfiled")}})
		if got := bot.say("/me"); !strings.Contains(got, `"name":"Robin"`) || !strings.Contains(got, w.owner.userID()) {
			t.Errorf("who it is: %s", got)
		}
		if resp, out := bot.do("PATCH", base+"/notes/"+note, map[string]any{"body": "Leeks and salt"}); resp.StatusCode != 200 || out["changed_by"] != id {
			t.Errorf("it changes a note: %d %v", resp.StatusCode, out)
		}
		thread := mo.make(w.ws, "note-threads", map[string]any{"note_id": note, "quote": "Leeks"})
		mo.make(w.ws, "note-comments", map[string]any{"note_id": note, "thread_id": thread, "body": "How many?"})
		bot.make(w.ws, "note-comments", map[string]any{"note_id": note, "thread_id": thread, "body": "Three."})
		if got := mo.say(base + "/notes/" + note + "/versions"); !strings.Contains(got, `"Robin"`) {
			t.Errorf("the history: %s", got)
		}
		// Its name, for whoever sees its work, without whose it is.
		if got := mo.say(base + "/former-members"); !strings.Contains(got, `"bot":true`) || !strings.Contains(got, "Robin") || strings.Contains(got, w.owner.userID()) {
			t.Errorf("its name: %s", got)
		}
		if _, err := w.s.runner.RunDue(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := mo.say("/me/notifications"); !strings.Contains(got, "Robin commented on Soup") {
			t.Errorf("Updates: %s", got)
		}
		// What it files in Unfiled is its person's, and nobody else's.
		resp, made := bot.do("POST", base+"/notes", map[string]any{"title": "Mine"})
		if resp.StatusCode != 201 || made["unfiled_by"] != w.owner.userID() || made["created_by"] != id {
			t.Errorf("one in Unfiled: %d %v", resp.StatusCode, made)
		}
		if resp, _ := bot.do("POST", base+"/notes/"+made["id"].(string)+"/duplicate", nil); resp.StatusCode >= 300 {
			t.Errorf("a copy of one in Unfiled: %d", resp.StatusCode)
		}
		// Nobody else has it, not even an admin of the notebook.
		if resp, _ := mo.do("PATCH", "/me/bots/"+id, map[string]any{"off": true}); resp.StatusCode != 404 {
			t.Errorf("someone else's bot: %d", resp.StatusCode)
		}
		if resp, _ := mo.do("GET", "/me/agent-runs?botId="+id, nil); resp.StatusCode != 200 || mo.say("/me/agent-runs?botId="+id) != "{\"items\":[]}\n" {
			t.Errorf("what someone else's bot did: %d", resp.StatusCode)
		}
		w.owner.do("PATCH", "/me/bots/"+id, map[string]any{"off": true})
		if resp, _ := bot.do("GET", "/me", nil); resp.StatusCode != 401 {
			t.Errorf("switched off: %d", resp.StatusCode)
		}
		w.owner.do("PATCH", "/me/bots/"+id, map[string]any{"off": false})
		if resp, _ := bot.do("GET", "/me", nil); resp.StatusCode != 200 {
			t.Errorf("switched on: %d", resp.StatusCode)
		}
		if resp, _ := w.owner.do("DELETE", "/me/bots/"+id, nil); resp.StatusCode != 204 {
			t.Errorf("deleting it: %d", resp.StatusCode)
		}
		if resp, _ := bot.do("GET", "/me", nil); resp.StatusCode != 401 {
			t.Errorf("deleted: %d", resp.StatusCode)
		}
		if got := mo.say(base + "/notes/" + note + "/versions"); !strings.Contains(got, `"Robin"`) {
			t.Errorf("the history of a deleted bot: %s", got)
		}
	})
}

// All that an agent did in one go goes back in one step, but for what someone has changed
// since.
func TestUndoingWhatAnAgentDid(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		base := "/notebooks/" + w.ws
		kitchen := w.owner.subnotebook(w.ws, "Kitchen")
		w.owner.subnotebook(w.ws, "Attic")
		put := func(title, body string) string {
			return w.owner.make(w.ws, "notes", map[string]any{"title": title, "body": body, "tags": []string{"old"}, "subnotebook_id": kitchen})
		}
		soup, bread, gone, both := put("Soup", "Leeks\n\nWater"), put("Bread", "Flour"), put("Gone", "Old"), put("Both", "One two three\n\nSecond")
		id, bot := w.s.bot(t, w.owner, "Robin", at(w.ws, "all"))
		a := bot.tools(t)
		a.do("add_to_note", map[string]any{"note": soup, "text": "Salt"})
		a.do("replace_in_note", map[string]any{"note": soup, "find": "Leeks", "with": "Onions"})
		a.do("update_note", map[string]any{"note": soup, "title": "Onion soup", "add_tags": []string{"new"}, "pinned": true})
		a.do("move_notes", map[string]any{"notes": []string{soup}, "subnotebook": "Attic"})
		a.do("delete_notes", map[string]any{"notes": []string{gone}})
		_, made := a.do("create_note", map[string]any{"title": "Made", "subnotebook": "Attic", "text": "By a bot", "fields": map[string]string{"Who": "Me"}})
		_, under := a.do("create_note", map[string]any{"title": "Under", "under": made["id"]})
		_, liked := a.do("create_note", map[string]any{"title": "Liked", "subnotebook": "Attic", "text": "Keep me"})
		w.owner.make(w.ws, "note-fields", map[string]any{"note_id": bread, "name": "Oven", "kind": "short_text", "value": "Hot"})
		_, twin := bot.do("POST", base+"/notes/"+bread+"/duplicate", nil)
		a.do("comment", map[string]any{"note": bread, "text": "Bake it."})
		a.do("move_notes", map[string]any{"notes": []string{bread}, "under": made["id"]})
		a.do("add_to_note", map[string]any{"note": both, "text": "From the bot"})
		a.do("replace_in_note", map[string]any{"note": both, "find": "two", "with": "2"})
		a.do("update_note", map[string]any{"note": both, "add_tags": []string{"bots"}, "title": "Both of us"})

		// Someone writes on meanwhile.
		w.owner.do("POST", base+"/notes/"+both+"/text", map[string]any{"find": "Second", "replace": "Second, and mine"})
		w.owner.do("PATCH", base+"/notes/"+both, map[string]any{"title": "Mine now", "tags": []string{"old", "bots", "mine"}})
		w.owner.do("PATCH", base+"/notes/"+liked["id"].(string), map[string]any{"body": "Keep me, please"})

		runs := w.owner.runs("/me/agent-runs?botId=" + id)
		if len(runs) != 1 || !strings.Contains(fmt.Sprint(runs[0]["notes"]), "Liked") {
			t.Fatalf("runs = %v", runs)
		}
		resp, run := w.owner.do("POST", "/me/agent-runs/"+runs[0]["id"].(string)+"/undo", nil)
		if resp.StatusCode != 200 || run["undoneAt"] == nil {
			t.Fatalf("undo = %d %v", resp.StatusCode, run)
		}
		read := func(id string) map[string]any {
			_, r := w.owner.do("GET", base+"/notes/"+id, nil)
			return r
		}
		for what, c := range map[string]struct{ got, want any }{
			"text":            {read(soup)["body"], "Leeks\n\nWater"},
			"title":           {read(soup)["title"], "Soup"},
			"tags":            {fmt.Sprint(read(soup)["tags"]), "[old]"},
			"pin":             {read(soup)["pinned_at"], nil},
			"place":           {read(soup)["subnotebook_id"], kitchen},
			"deleted":         {read(gone)["deleted_at"], nil},
			"made":            {read(made["id"].(string))["deleted_at"] != nil, true},
			"a copy":          {read(twin["id"].(string))["deleted_at"] != nil, true},
			"made under it":   {read(under["id"].(string))["deleted_at"] != nil, true},
			"moved under it":  {read(bread)["parent_id"], nil},
			"changed since":   {read(liked["id"].(string))["deleted_at"], nil},
			"its words":       {read(liked["id"].(string))["body"], "Keep me, please"},
			"both's text":     {read(both)["body"], "One two three\n\nSecond, and mine"},
			"both's title":    {read(both)["title"], "Mine now"},
			"both's tags":     {fmt.Sprint(read(both)["tags"]), "[old mine]"},
			"the bot's words": {strings.Contains(w.owner.say(base+"/note-comments?note_id="+bread), "Bake it."), false},
		} {
			if c.got != c.want {
				t.Errorf("%s: %v, want %v", what, c.got, c.want)
			}
		}
		kept := fmt.Sprint(run["kept"])
		if !strings.Contains(kept, "Liked") || len(run["kept"].([]any)) != 1 {
			t.Errorf("kept = %s", kept)
		}
		if resp, _ := w.owner.do("POST", "/me/agent-runs/"+runs[0]["id"].(string)+"/undo", nil); resp.StatusCode != 409 {
			t.Errorf("undone twice: %d", resp.StatusCode)
		}
		if other := w.s.join(t, w.owner, w.ws, "mo@example.com", "Mo", "admin"); true {
			if resp, _ := other.do("POST", "/me/agent-runs/"+runs[0]["id"].(string)+"/undo", nil); resp.StatusCode != 404 {
				t.Errorf("someone else's: %d", resp.StatusCode)
			}
		}
		// The next thing it does is another run.
		a.do("add_to_note", map[string]any{"note": soup, "text": "Again"})
		if runs := w.owner.runs("/me/agent-runs?botId=" + id); len(runs) != 2 {
			t.Errorf("runs after = %v", runs)
		}
	})
}

// An undo does no more than its person may, and says nothing of what they see no more.
func TestUndoingWithLessAccess(t *testing.T) {
	d := dbtest.Open(t)
	b := newSecrets(t, d)
	person := b.people["member who edits"]
	note := b.subnotebook["note"]
	_, bot := b.s.bot(t, person, "Robin", at(b.ws, b.subnotebook["subnotebook"]))
	if resp, out := bot.do("PATCH", "/notebooks/"+b.ws+"/notes/"+note, map[string]any{"body": "Written over"}); resp.StatusCode != 200 {
		t.Fatalf("write = %d %v", resp.StatusCode, out)
	}
	bots := person.list("/me/bots")
	b.author.do("DELETE", "/notebooks/"+b.ws+"/subnotebooks/"+b.subnotebook["subnotebook"]+"/people/"+person.userID(), nil)
	path := "/me/agent-runs?botId=" + bots[0]["id"].(string)
	runs := person.runs(path)
	if len(runs) != 1 || len(runs[0]["notes"].([]any)) != 0 || strings.Contains(strings.ToLower(person.say(path)), "quillfish") {
		t.Errorf("runs = %v", runs)
	}
	_, run := person.do("POST", "/me/agent-runs/"+runs[0]["id"].(string)+"/undo", nil)
	if len(run["kept"].([]any)) != 1 || strings.Contains(strings.ToLower(fmt.Sprint(run)), "quillfish") {
		t.Errorf("undone = %v", run)
	}
	if _, r := b.author.do("GET", "/notebooks/"+b.ws+"/notes/"+note, nil); r["body"] != "Written over" {
		t.Errorf("the text = %v", r["body"])
	}
	// Its places are left as they can be.
	if resp, out := person.do("PATCH", "/me/bots/"+bots[0]["id"].(string), map[string]any{"places": []any{at(b.ws, b.subnotebook["subnotebook"]), at(b.ws, "unfiled")}}); resp.StatusCode != 200 || len(out["places"].([]any)) != 1 {
		t.Errorf("places = %d %v", resp.StatusCode, out)
	}
}

// With someone's account go their bots' tokens and names, their rules, and the words that
// their agents' runs hold.
func TestDeletingAnAccountWithBots(t *testing.T) {
	d := dbtest.Open(t)
	w := newTokenWorld(t, d)
	mo := w.s.join(t, w.owner, w.ws, "mo@example.com", "Mo", "member")
	_, bot := w.s.bot(t, mo, "Robin", at(w.ws, "all"))
	bot.make(w.ws, "notes", map[string]any{"title": "By a bot", "subnotebook_id": w.owner.subnotebook(w.ws, "Kitchen")})
	mo.do("POST", "/me/rules", map[string]any{"notebookId": w.ws, "event": "tag", "eventValue": "x", "action": "pin"})
	if resp, out := mo.do("POST", "/me/delete", map[string]any{"email": "mo@example.com"}); resp.StatusCode >= 300 {
		t.Fatalf("delete = %d %v", resp.StatusCode, out)
	}
	if resp, _ := bot.do("GET", "/me", nil); resp.StatusCode != 401 {
		t.Errorf("its token: %d", resp.StatusCode)
	}
	if got := w.owner.say("/notebooks/" + w.ws + "/former-members"); strings.Contains(got, "Robin") {
		t.Errorf("its name: %s", got)
	}
	for _, table := range []string{"rules", "agent_runs", "agent_changes"} {
		n := 0
		if err := d.QueryRowContext(t.Context(), "SELECT COUNT(*) FROM "+table).Scan(&n); err != nil || n != 0 {
			t.Errorf("%s: %d left, %v", table, n, err)
		}
	}
}
