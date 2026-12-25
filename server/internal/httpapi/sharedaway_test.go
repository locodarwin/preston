package httpapi

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Requests that name something hidden in what they send, and not in their address, are
// answered as if there were no such thing. hidden_test.go asks by address.
func TestNoRequestTellsOfWhatItNames(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		before := b.secretRows()
		ws := "/notebooks/" + b.ws
		send := func(method, path string, body func(id string) any) func(*client, string) (int, string) {
			return func(c *client, id string) (int, string) { return b.ask(c, method, path, body(id)) }
		}
		ownBot := map[*client]string{}
		for _, c := range b.people {
			resp, made := c.do("POST", "/me/bots", map[string]any{"name": "Robin"})
			if resp.StatusCode != 201 {
				t.Fatalf("a bot = %d %v", resp.StatusCode, made)
			}
			ownBot[c] = made["id"].(string)
		}
		for _, q := range []struct {
			what, entity string
			ask          func(c *client, id string) (int, string)
		}{
			{"merges it into another", "note", send("POST", ws+"/notes/"+b.open["note"]+"/merge", func(id string) any { return map[string]any{"note_ids": []string{id}} })},
			{"copies its text into another", "note", send("POST", ws+"/note-templates/"+uuid.NewString()+"/notes", func(id string) any { return map[string]any{"parent_id": id} })},
			{"uploads a file into it", "subnotebook", func(c *client, id string) (int, string) {
				return b.form(c, ws+"/file-uploads", map[string]string{"subnotebook_id": id})
			}},
			{"uploads a file into it", "folder", func(c *client, id string) (int, string) {
				return b.form(c, ws+"/file-uploads", map[string]string{"folder_id": id})
			}},
			{"saves it to Files", "note_attachment", send("POST", ws+"/file-saves", func(id string) any { return map[string]any{"attachment_id": id} })},
			{"imports into it", "subnotebook", func(c *client, id string) (int, string) {
				return b.form(c, ws+"/imports", map[string]string{"subnotebook": id})
			}},
			{"asks about it", "subnotebook", send("POST", "/asking/questions", func(id string) any {
				return map[string]any{"question": "What is there?", "notebookId": b.ws, "subnotebookId": id}
			})},
			{"finds what is close in it", "subnotebook", send("POST", "/asking/close", func(id string) any {
				return map[string]any{"words": "Quillfish", "notebookId": b.ws, "subnotebookId": id}
			})},
			{"gives a token it", "subnotebook", send("POST", "/me/tokens", func(id string) any {
				return map[string]any{"name": "No", "canWrite": false, "places": []any{at(b.ws, id)}}
			})},
			{"gives a bot it", "subnotebook", func(c *client, id string) (int, string) {
				return b.ask(c, "PATCH", "/me/bots/"+ownBot[c], map[string]any{"places": []any{at(b.ws, id)}})
			}},
			{"makes a rule to move there", "subnotebook", send("POST", "/me/rules", func(id string) any {
				return map[string]any{"notebookId": b.ws, "event": "tag", "eventValue": "x", "action": "move", "actionValue": id}
			})},
			{"tries a rule about it", "subnotebook", send("POST", "/me/rules/preview", func(id string) any {
				return map[string]any{"notebookId": b.ws, "event": "place", "eventValue": id, "action": "pin"}
			})},
			{"says it holds it", "note", func(c *client, id string) (int, string) {
				_, boot := c.do("GET", ws+"/sync/bootstrap?schema="+itoa(syncer.Schema), nil)
				epoch, _ := boot["epoch"].(string)
				return b.ask(c, "POST", ws+"/sync/held", map[string]any{"epoch": epoch, "seq": boot["seq"],
					"rows": []any{map[string]any{"entity": "note", "id": id, "clocks": map[string]string{}}}})
			}},
			{"filters a kept search by it", "subnotebook", func(c *client, id string) (int, string) {
				code, got := b.ask(c, "GET", ws+"/notes?q=in:"+id, nil)
				return code, volatile.ReplaceAllString(got, "~")
			}},
		} {
			for who, c := range b.people {
				for _, id := range b.hidden(who, q.entity) {
					random := uuid.NewString()
					code, got := q.ask(c, id)
					wantCode, want := q.ask(c, random)
					if code != wantCode || strings.ReplaceAll(got, id, random) != want {
						t.Errorf("%s %s: %d %s; one that never was: %d %s", who, q.what, code, got, wantCode, want)
					}
					b.clean(who, q.what, got, id)
				}
			}
		}
		if after := b.secretRows(); after != before {
			t.Errorf("what was hidden changed:\n%s\n%s", before, after)
		}
	})
}

// Someone taken out of a notebook, someone who never was in it and a browser that is not
// signed in get nothing from any endpoint of it, not even whether a thing is there.
func TestWhoIsNotInANotebookGetsNothing(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		owner, gone := b.people["notebook owner"], b.people["member who edits"]
		if resp, out := owner.do("DELETE", "/notebooks/"+b.ws+"/members/"+gone.userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("taking them out = %d %v", resp.StatusCode, out)
		}
		away := map[string]struct {
			c    *client
			code int
		}{"taken out": {gone, 404}, "never in it": {b.people["outsider"], 404}, "signed out": {b.s.browser(t), 401}}
		var spec struct {
			Paths map[string]map[string]json.RawMessage `json:"paths"`
		}
		if err := json.Unmarshal(openAPI, &spec); err != nil {
			t.Fatal(err)
		}
		row := map[string]string{"attachmentId": b.open["note_attachment"], "userId": owner.userID(), "day": "2026-12-24"}
		for _, e := range syncer.Describe() {
			if id := b.open[e.Name]; id != "" {
				row[strings.ToLower(e.Type[:1])+e.Type[1:]+"Id"] = id
			}
		}
		for path, methods := range spec.Paths {
			if !strings.HasPrefix(path, "/notebooks/{notebookId}") {
				continue
			}
			at := strings.ReplaceAll(path, "{notebookId}", b.ws)
			for name, id := range row {
				at = strings.ReplaceAll(at, "{"+name+"}", id)
			}
			if i := strings.IndexByte(at, '{'); i >= 0 {
				at = at[:i] + uuid.NewString() + at[strings.IndexByte(at, '}')+1:]
			}
			if strings.Contains(path, "/sync/") {
				at += "?after=0&schema=" + itoa(syncer.Schema)
			}
			for method, raw := range methods {
				method = strings.ToUpper(method)
				if method == "PARAMETERS" {
					continue
				}
				var body any
				if strings.Contains(string(raw), "multipart/form-data") {
					body = aFile
				} else if method != http.MethodGet && strings.Contains(string(raw), "requestBody") {
					body = map[string]any{}
				}
				for who, p := range away {
					code, got := b.ask(p.c, method, at, body)
					// A body that is not one, a device's copy that is no copy of this server's
					// and what the server does not do are refused before anything is looked up.
					early := []int{400, 426, 503}
					if strings.HasSuffix(path, "/sync/changes") {
						early = []int{410}
					}
					held := strings.HasSuffix(path, "/sync/held") && strings.Contains(got, `"notebook":"unknown"`)
					if code != p.code && !held && (who == "signed out" || !slices.Contains(early, code)) {
						t.Errorf("%s, %s %s: %d %.300s", who, method, path, code, got)
					}
					for _, word := range []string{"Harbor", "Quillfish", "Vellumcrab", "Basaltmoth", `"Open"`, "@example.com"} {
						if strings.Contains(got, word) {
							t.Errorf("%s, %s %s says %s: %.300s", who, method, path, word, got)
						}
					}
				}
			}
		}
		// Nor from what is about themselves, but for the log of what they did.
		for path, methods := range spec.Paths {
			if _, reads := methods["get"]; !reads || strings.Contains(path, "{") || strings.HasPrefix(path, "/auth") || strings.HasPrefix(path, "/admin") || path == "/me/security-events" {
				continue
			}
			_, got := b.ask(gone, "GET", path, nil)
			for _, word := range []string{"Harbor", "Quillfish", "Vellumcrab", "Basaltmoth", b.ws} {
				if strings.Contains(got, word) {
					t.Errorf("taken out, GET %s says %s: %.300s", path, word, got)
				}
			}
		}
	})
}

// What is left of a hidden thing in an answer about something else.
func TestNothingElseTellsOfWhatIsHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		ws := "/notebooks/" + b.ws
		mo := b.people["member"]

		// A copy goes after the notes beside it, of which someone else's unfiled ones are none.
		mine := mo.make(b.ws, "notes", map[string]any{"title": "Mine"})
		copyKey := func() string {
			_, out := mo.do("POST", ws+"/notes/"+mine+"/duplicate", map[string]any{})
			id := named(out, "id")
			_, row := mo.do("GET", ws+"/notes/"+id, nil)
			key := named(row, "sort_key")
			mo.do("DELETE", ws+"/notes/"+id, nil)
			return key
		}
		was := copyKey()
		for range 3 {
			b.author.make(b.ws, "notes", map[string]any{"title": "Vellumcrab"})
		}
		if is := copyKey(); was == "" || is != was {
			t.Errorf("a copy in one's own Unfiled is at %q, and at %q once someone else has more notes in theirs", was, is)
		}

		// A guest searches by the name of someone they are not told of: as by any word.
		commenter, reader := b.people["commenter"], b.people["reader"]
		into := ws + "/subnotebooks/" + b.subnotebook["subnotebook"] + "/people/" + commenter.userID()
		b.author.do("PUT", into, map[string]string{"role": "editor"})
		commenter.make(b.ws, "notes", map[string]any{"subnotebook_id": b.subnotebook["subnotebook"], "title": "Theirs"})
		// A reader is not told of the other readers.
		b.author.do("PUT", into, map[string]string{"role": "reader"})
		if _, people := b.ask(reader, "GET", ws+"/people", nil); strings.Contains(people, commenter.userID()) {
			t.Fatalf("a reader is told of another: %s", people)
		}
		_, found := b.ask(reader, "GET", ws+"/notes?q=by:The-commenter", nil)
		_, none := b.ask(reader, "GET", ws+"/notes?q=by:Nobody-here", nil)
		if found != none {
			t.Errorf("a search by a name that is kept from them finds %s; by one that is nobody's: %s", found, none)
		}

		// Whether somebody has a note for a day is theirs to know: the ID of one can be worked
		// out, so a link to it says neither that it is gone nor, by leaving that out, that it
		// is there.
		if resp, out := b.author.do("PUT", ws+"/daily-notes/2026-12-01", nil); resp.StatusCode >= 300 {
			t.Fatalf("a daily note = %d %v", resp.StatusCode, out)
		}
		has, hasNot := syncer.DayNoteID(b.ws, b.author.userID(), "2026-12-01", 1), syncer.DayNoteID(b.ws, b.author.userID(), "2026-12-02", 1)
		mo.make(b.ws, "notes", map[string]any{"title": "Links", "body": "[a](/?note=" + has + ") [b](/?note=" + hasNot + ")"})
		_, untidy := b.ask(mo, "GET", ws+"/untidy", nil)
		if strings.Contains(untidy, has) != strings.Contains(untidy, hasNot) {
			t.Errorf("links to someone's daily notes tell which are there: %s", untidy)
		}
		push := func(id, day string) string {
			_, got := b.ask(mo, "POST", ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{
				op("probe", "note", id, map[string]any{"unfiled_by": mo.userID(), "created_by": mo.userID(), "title": "", "day": day, "sort_key": "a0"})}})
			return strings.ReplaceAll(volatile.ReplaceAllString(got, "~"), id, "it")
		}
		if got, want := push(has, "2026-12-01"), push(hasNot, "2026-12-02"); got != want || strings.Contains(got, `"applied"`) {
			t.Errorf("making someone's daily note tells whether it is there: %s; %s", got, want)
		}
	})
}

func itoa(n int) string { raw, _ := json.Marshal(n); return string(raw) }

// Who may only read or comment changes nothing there, by any way in.
func TestAReaderChangesNothing(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		in := b.subnotebook
		other := b.author.make(b.ws, "notes", map[string]any{"subnotebook_id": in["subnotebook"], "title": "Other", "body": "# One\n\na\n\n# Two\n\nb"})
		_, versions := b.author.do("GET", "/notebooks/"+b.ws+"/notes/"+other+"/versions", nil)
		version := ""
		if list, _ := versions["items"].([]any); len(list) > 0 {
			version = named(list[0], "id")
		}
		ws, note := "/notebooks/"+b.ws, "/notebooks/"+b.ws+"/notes/"+in["note"]
		before := b.secretRows()
		for _, who := range []string{"reader", "commenter"} {
			c := b.people[who]
			for _, q := range []struct {
				method, path string
				body         any
			}{
				{"POST", note + "/duplicate", map[string]any{}},
				{"POST", note + "/merge", map[string]any{"note_ids": []string{other}}},
				{"POST", ws + "/notes/" + other + "/split", nil},
				{"POST", note + "/text", map[string]any{"append": "Hi"}},
				{"PATCH", note, map[string]any{"tags": []string{}}},
				{"PATCH", note, map[string]any{"pinned_at": "2026-12-01T10:00:00Z"}},
				{"PATCH", note, map[string]any{"locked_by": c.userID()}},
				{"POST", note + "/versions", map[string]any{"name": "Mine"}},
				{"PATCH", ws + "/notes/" + other + "/versions/" + version, map[string]any{"name": "Mine"}},
				{"POST", note + "/attachments", aFile},
				{"POST", note + "/linked-images", map[string]any{"url": "https://example.com/a.png"}},
				{"POST", ws + "/note-moves", map[string]any{"note_ids": []string{in["note"]}}},
				{"POST", ws + "/file-saves", map[string]any{"attachment_id": in["note_attachment"], "subnotebook_id": in["subnotebook"]}},
				{"POST", ws + "/files/" + in["file"] + "/check-out", nil},
				{"POST", ws + "/files/" + in["file"] + "/versions", aFile},
				{"DELETE", ws + "/files/" + in["file"], nil},
				{"DELETE", ws + "/folders/" + in["folder"], nil},
				{"PATCH", ws + "/subnotebooks/" + in["subnotebook"], map[string]any{"name": "Mine"}},
				{"DELETE", ws + "/subnotebooks/" + in["subnotebook"], nil},
				{"PUT", ws + "/subnotebooks/" + in["subnotebook"] + "/private", map[string]any{"private": false}},
				{"PUT", ws + "/subnotebooks/" + in["subnotebook"] + "/notebook", map[string]any{"notebookId": b.ws}},
				{"PUT", ws + "/asking", map[string]any{"on": true, "to": ""}},
			} {
				if code, got := b.ask(c, q.method, q.path, q.body); code < 400 {
					t.Errorf("%s, %s %s %v: %d %.200s", who, q.method, strings.ReplaceAll(q.path, b.ws, "ws"), q.body, code, got)
				}
			}
			// Nor what is on notes they read: a tag changed everywhere is changed in none.
			if _, got := b.ask(c, "POST", ws+"/tag-changes", map[string]any{"tag": "Quillfish", "to": "mine"}); strings.Contains(got, `"applied"`) {
				t.Errorf("%s changes a tag: %s", who, got)
			}
			if code, got := b.form(c, ws+"/imports", map[string]string{"subnotebook": in["subnotebook"]}); code < 400 {
				t.Errorf("%s imports: %d %s", who, code, got)
			}
		}
		if after := b.secretRows(); after != before {
			t.Errorf("it changed:\n%s\n%s", before, after)
		}
	})
}

// form sends a small file with a form's fields.
func (b *secrets) form(c *client, path string, fields map[string]string) (int, string) {
	b.t.Helper()
	code, out := b.s.uploadFile(b.t, c, path, fields, "new.txt", "new")
	raw, _ := json.Marshal(out)
	return code, string(raw)
}
