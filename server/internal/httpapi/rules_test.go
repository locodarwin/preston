package httpapi

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

func TestRulesDoTheirPart(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		mo := w.s.join(t, w.owner, w.ws, "mo@example.com", "Mo", "member")
		base := "/notebooks/" + w.ws
		recipes, inbox, attic := w.owner.subnotebook(w.ws, "Recipes"), w.owner.subnotebook(w.ws, "Inbox"), w.owner.subnotebook(w.ws, "Attic")
		template := w.owner.make(w.ws, "note-templates", map[string]any{"name": "Call", "fields": []any{map[string]any{"id": "who", "name": "Who", "kind": "short_text"}}})
		rule := func(event, about, action, to string) string {
			t.Helper()
			resp, made := w.owner.do("POST", "/me/rules", map[string]any{"notebookId": w.ws, "event": event, "eventValue": about, "action": action, "actionValue": to})
			if resp.StatusCode != 201 {
				t.Fatalf("rule = %d %v", resp.StatusCode, made)
			}
			return made["id"].(string)
		}
		note := func(c *client, title string, fields map[string]any) string {
			t.Helper()
			all := map[string]any{"title": title, "subnotebook_id": inbox}
			for k, v := range fields {
				all[k] = v
			}
			return c.make(w.ws, "notes", all)
		}
		read := func(id string) map[string]any {
			_, r := w.owner.do("GET", base+"/notes/"+id, nil)
			return r
		}

		old := note(w.owner, "Old soup", map[string]any{"tags": []string{"recipe/soup"}})
		about := map[string]any{"notebookId": w.ws, "event": "tag", "eventValue": "recipe", "action": "move", "actionValue": recipes}
		_, seen := w.owner.do("POST", "/me/rules/preview", about)
		if got := fmt.Sprint(seen); !strings.Contains(got, "Old soup") || read(old)["subnotebook_id"] != inbox {
			t.Errorf("a look = %s", got)
		}
		tagged := rule("tag", "recipe", "move", recipes)
		rule("place", recipes, "pin", "")
		rule("template", template, "tag", "calls")
		// Two that undo each other's work.
		rule("place", attic, "move", inbox)
		rule("place", inbox, "move", attic)

		// One rule leads to another, and the answer is the note as they left it.
		soup := note(w.owner, "Soup", map[string]any{"subnotebook_id": nil})
		_, out := w.owner.do("PATCH", base+"/notes/"+soup, map[string]any{"tags": []string{"Recipe"}})
		if out["subnotebook_id"] != recipes || out["pinned_at"] == nil {
			t.Errorf("tagged: %v", out)
		}
		// From a device too, and only as it gets the tag.
		bread := note(w.owner, "Bread", map[string]any{"subnotebook_id": nil})
		tagIt := op("0000000000000001", "note", bread, map[string]any{"tags": []string{"recipe/bread"}})
		tagIt["hlc"] = fmt.Sprintf("%013d-0000-0000000000000001", time.Now().Add(time.Second).UnixMilli()) // after the note, not in the same millisecond
		w.owner.push(w.ws, tagIt)
		if read(bread)["subnotebook_id"] != recipes {
			t.Errorf("from a device: %v", read(bread)["subnotebook_id"])
		}
		w.owner.do("PATCH", base+"/notes/"+bread, map[string]any{"subnotebook_id": nil, "tags": []string{"recipe/bread", "dough"}})
		if read(bread)["subnotebook_id"] != nil {
			t.Error("another tag moved it again")
		}
		_, call := w.owner.do("POST", base+"/note-templates/"+template+"/notes", map[string]any{"title": "Ann"})
		if got := fmt.Sprint(call["tags"]); got != "[calls]" {
			t.Errorf("from a template: %v", call)
		}
		// They end, and the note is somewhere.
		loop := note(w.owner, "Round", map[string]any{"subnotebook_id": inbox})
		if at := read(loop)["subnotebook_id"]; at != inbox && at != attic {
			t.Errorf("going round: %v", at)
		}
		// Unfiled is an event and an action of its own.
		stray := rule("unfiled", "", "tag", "stray")
		if id := note(w.owner, "Loose", map[string]any{"subnotebook_id": nil}); fmt.Sprint(read(id)["tags"]) != "[stray]" {
			t.Errorf("came to Unfiled: %v", read(id)["tags"])
		}
		out1 := rule("tag", "loose", "unfile", "")
		if id := note(w.owner, "Freed", map[string]any{"tags": []string{"loose"}, "subnotebook_id": recipes}); read(id)["subnotebook_id"] != nil {
			t.Error("a rule moved nothing to Unfiled")
		}
		for _, id := range []string{stray, out1} {
			w.owner.do("DELETE", "/me/rules/"+id, nil)
		}
		// Someone else's changes set nothing off.
		if id := note(mo, "Mo's", map[string]any{"tags": []string{"recipe"}, "subnotebook_id": attic}); read(id)["subnotebook_id"] != attic {
			t.Error("a rule ran on what someone else did")
		}
		if resp, _ := mo.do("PATCH", "/me/rules/"+tagged, map[string]any{"enabled": false}); resp.StatusCode != 404 {
			t.Errorf("someone else's rule: %d", resp.StatusCode)
		}

		// Undone, and by itself.
		runs := w.owner.runs("/me/agent-runs?rules=true")
		var move map[string]any
		for _, r := range runs {
			if r["name"] == "Tagged recipe: move to Recipes" && strings.Contains(fmt.Sprint(r["notes"]), "Soup") {
				move = r
			}
		}
		if move == nil {
			t.Fatalf("runs = %v", runs)
		}
		w.owner.do("POST", "/me/agent-runs/"+move["id"].(string)+"/undo", nil)
		if r := read(soup); r["subnotebook_id"] != nil || fmt.Sprint(r["tags"]) != "[Recipe]" {
			t.Errorf("undone: %v %v", r["subnotebook_id"], r["tags"])
		}

		// What an agent sets off is part of what it did, even out of its places.
		_, bot := w.s.bot(t, w.owner, "Robin", at(w.ws, "unfiled"))
		resp, tea := bot.do("POST", base+"/notes", map[string]any{"title": "Tea", "tags": []string{"recipe"}})
		if resp.StatusCode != 201 {
			t.Fatalf("a bot's = %d %v", resp.StatusCode, tea)
		}
		if r := read(tea["id"].(string)); r["subnotebook_id"] != recipes {
			t.Errorf("a bot's: %v", r["subnotebook_id"])
		}
		if resp, _ := bot.do("GET", base+"/notes/"+tea["id"].(string), nil); resp.StatusCode != 404 {
			t.Errorf("a bot follows its note out of its places: %d", resp.StatusCode)
		}
		bots := w.owner.list("/me/bots")
		run := w.owner.runs("/me/agent-runs?botId=" + bots[0]["id"].(string))[0]
		if _, undone := w.owner.do("POST", "/me/agent-runs/"+run["id"].(string)+"/undo", nil); len(undone["kept"].([]any)) != 0 || read(tea["id"].(string))["deleted_at"] == nil {
			t.Errorf("undoing a bot's: %v", undone)
		}

		w.owner.do("PATCH", "/me/rules/"+tagged, map[string]any{"enabled": false})
		if id := note(w.owner, "Off", map[string]any{"subnotebook_id": nil, "tags": []string{"recipe"}}); read(id)["subnotebook_id"] != nil {
			t.Error("a rule that is off ran")
		}
		if resp, _ := w.owner.do("DELETE", "/me/rules/"+tagged, nil); resp.StatusCode != 204 || len(w.owner.list("/me/rules")) != 4 {
			t.Errorf("deleting one: %d", resp.StatusCode)
		}
	})
}

// A rule does nothing its person couldn't, and names nothing they see no more.
func TestARuleWithLessAccess(t *testing.T) {
	d := dbtest.Open(t)
	b := newSecrets(t, d)
	person := b.people["member who edits"]
	place := b.subnotebook["subnotebook"]
	said := map[string]any{"notebookId": b.ws, "event": "tag", "eventValue": "x", "action": "move", "actionValue": place}
	if resp, out := person.do("POST", "/me/rules", said); resp.StatusCode != 201 || out["actionName"] == "" {
		t.Fatalf("rule = %d %v", resp.StatusCode, out)
	}
	_, bot := b.s.bot(t, person, "Robin", at(b.ws, "unfiled"))
	stays := func(when string) {
		t.Helper()
		id := bot.make(b.ws, "notes", map[string]any{"title": "x", "tags": []string{"x"}})
		if _, r := person.do("GET", "/notebooks/"+b.ws+"/notes/"+id, nil); r["subnotebook_id"] != nil {
			t.Errorf("%s, a rule moved it to %v", when, r["subnotebook_id"])
		}
	}
	b.author.do("PUT", "/notebooks/"+b.ws+"/subnotebooks/"+place+"/people/"+person.userID(), map[string]string{"role": "reader"})
	stays("as a reader")
	b.author.do("DELETE", "/notebooks/"+b.ws+"/subnotebooks/"+place+"/people/"+person.userID(), nil)
	stays("with nothing")
	if got := person.say("/me/rules"); strings.Contains(strings.ToLower(got), "quillfish") {
		t.Errorf("rules = %s", got)
	}
	id := person.make(b.ws, "notes", map[string]any{"title": "Mine", "tags": []string{"x"}})
	if _, r := person.do("GET", "/notebooks/"+b.ws+"/notes/"+id, nil); r["subnotebook_id"] != nil {
		t.Errorf("it went to %v", r["subnotebook_id"])
	}
	for _, path := range []string{"/me/rules", "/me/rules/preview"} {
		if resp, out := person.do("POST", path, said); resp.StatusCode != 400 || strings.Contains(strings.ToLower(fmt.Sprint(out)), "quillfish") {
			t.Errorf("%s = %d %v", path, resp.StatusCode, out)
		}
	}
	// A word is no subnotebook, and Unfiled has no value.
	for _, c := range [][4]string{{"tag", "x", "move", "unfiled"}, {"place", "unfiled", "pin", ""}, {"unfiled", "x", "pin", ""}, {"tag", "x", "unfile", "x"}, {"unfiled", "", "unfile", ""}} {
		if resp, out := person.do("POST", "/me/rules", map[string]any{"notebookId": b.ws, "event": c[0], "eventValue": c[1], "action": c[2], "actionValue": c[3]}); resp.StatusCode != 400 {
			t.Errorf("%v = %d %v", c, resp.StatusCode, out)
		}
	}
}
