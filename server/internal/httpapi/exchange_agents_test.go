package httpapi

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

func (c *client) export(t *testing.T, ws, query string) string {
	t.Helper()
	code, raw, _ := c.download("/notebooks/" + ws + "/export?" + query)
	if code != 200 {
		t.Fatalf("export = %d %.200s", code, raw)
	}
	return unzipped(t, []byte(raw))
}

// An agent takes out what it reaches, with its history, comments and files, and nothing of
// the rest that its person sees: not a note, a picture, a favorite or a word.
func TestAnAgentExportsWhatItReaches(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		base := "/notebooks/" + w.ws
		given, other := w.owner.subnotebook(w.ws, "Givenplace"), w.owner.subnotebook(w.ws, "Otherplace")
		far := w.owner.make(w.ws, "notes", map[string]any{"title": "Farnote", "subnotebook_id": other, "body": "Farwords"})
		code, up := w.s.uploadFile(t, w.owner, base+"/notes/"+far+"/attachments", nil, "farpicture.txt", "Farbytes")
		if code != 201 {
			t.Fatalf("upload = %d %v", code, up)
		}
		picture := base + "/attachments/" + named(up, "id") + "/file"
		note := w.owner.make(w.ws, "notes", map[string]any{"title": "Nearnote", "subnotebook_id": given, "body": "Before"})
		w.owner.do("PATCH", base+"/notes/"+note, map[string]any{"body": "After ![](/api/v1" + picture + ")"})
		thread := w.owner.make(w.ws, "note-threads", map[string]any{"note_id": note, "quote": "After"})
		w.owner.make(w.ws, "note-comments", map[string]any{"note_id": note, "thread_id": thread, "body": "Nearcomment"})
		if code, up := w.s.uploadFile(t, w.owner, base+"/notes/"+note+"/attachments", nil, "near.txt", "Nearbytes"); code != 201 {
			t.Fatalf("upload = %d %v", code, up)
		}
		w.owner.make(w.ws, "notes", map[string]any{"title": "Loosenote"})
		w.owner.make(w.ws, "note-templates", map[string]any{"name": "Sharedtemplate"})
		w.owner.make(w.ws, "dictionary-words", map[string]any{"word": "Ownword", "user_id": w.owner.userID()})
		w.owner.make(w.ws, "dictionary-words", map[string]any{"word": "Placeword", "subnotebook_id": given})
		w.owner.make(w.ws, "saved-searches", map[string]any{"name": "Ownsearch", "query": "x", "filters": []any{}})
		w.owner.make(w.ws, "favorites", map[string]any{"note_id": note})

		_, one := w.s.bot(t, w.owner, "Robin", at(w.ws, given))
		_, more := w.s.bot(t, w.owner, "Wren", at(w.ws, given), at(w.ws, places.Unfiled))
		_, whole := w.s.bot(t, w.owner, "Finch", at(w.ws, places.All))
		here := []string{"Nearnote", "Before", "After", "Nearcomment", "Nearbytes"}
		hidden := []string{"Farnote", "Farwords", "Farbytes", "farpicture", "Otherplace"}
		mine := []string{"Ownword", "Placeword", "Ownsearch", `"favorite"`}
		for who, c := range map[string]struct {
			c         *client
			says, not [][]string
		}{
			"their person":          {w.owner, [][]string{here, hidden, mine, {"Loosenote", "Sharedtemplate"}}, nil},
			"a token for all":       {w.s.token(t, w.owner, false), [][]string{here, hidden, mine, {"Loosenote", "Sharedtemplate"}}, nil},
			"a token for a place":   {w.s.token(t, w.owner, false, at(w.ws, given)), [][]string{here}, [][]string{hidden, mine, {"Loosenote", "Sharedtemplate"}}},
			"a bot for a place":     {one, [][]string{here}, [][]string{hidden, mine, {"Loosenote", "Sharedtemplate"}}},
			"a bot in Unfiled too":  {more, [][]string{here, {"Loosenote"}}, [][]string{hidden, mine, {"Sharedtemplate"}}},
			"a bot for a notebook":  {whole, [][]string{here, hidden, {"Loosenote", "Sharedtemplate"}}, [][]string{mine}},
			"a token for templates": {w.s.token(t, w.owner, false, at(w.ws, places.Shared)), [][]string{{"Sharedtemplate"}}, [][]string{here, hidden, mine, {"Loosenote"}}},
		} {
			got := c.c.export(t, w.ws, "history=true")
			for _, list := range c.says {
				for _, word := range list {
					if !strings.Contains(got, word) {
						t.Errorf("the export of %s lacks %s", who, word)
					}
				}
			}
			for _, list := range c.not {
				for _, word := range list {
					if strings.Contains(got, word) {
						t.Errorf("the export of %s has %s", who, word)
					}
				}
			}
		}
		for _, query := range []string{"subnotebook=" + other, "note=" + far, "note=" + note + "&note=" + far} {
			if code, _, _ := one.download(base + "/export?" + query); code != 404 {
				t.Errorf("a bot exports %s: %d", query, code)
			}
		}
	})
}

// What agents and rules are set up with, and what is kept of their work, is in no export.
func TestAnExportHoldsNoSecrets(t *testing.T) {
	d := dbtest.Open(t)
	w := newTokenWorld(t, d)
	sub := w.owner.subnotebook(w.ws, "Here")
	id, bot := w.s.bot(t, w.owner, "Robin", at(w.ws, sub))
	bot.under("Runname", "POST", "/notebooks/"+w.ws+"/notes", map[string]any{"title": "By a bot", "subnotebook_id": sub})
	_, made := w.owner.do("POST", "/me/tokens", map[string]any{"name": "Tokenname", "canWrite": true, "allNotebooks": true})
	_, rule := w.owner.do("POST", "/me/rules", map[string]any{"notebookId": w.ws, "event": "tag", "eventValue": "Ruletag", "action": "pin"})
	run := w.owner.runs("/me/agent-runs?botId=" + id)[0]
	never := []string{"Runname", "Tokenname", "Its token", "Ruletag", "preston_", made["secret"].(string), named(made["token"], "id"), rule["id"].(string), run["id"].(string)}
	rows, err := d.QueryContext(t.Context(), "SELECT token_hash FROM api_tokens")
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var hash string
		if err := rows.Scan(&hash); err != nil {
			t.Fatal(err)
		}
		never = append(never, hash)
	}
	_ = rows.Close()
	got := w.owner.export(t, w.ws, "history=true")
	if !strings.Contains(got, "By a bot") {
		t.Fatal("the export is not of the notebook")
	}
	for _, word := range never {
		if word == "" || strings.Contains(got, word) {
			t.Errorf("an export has %q", word)
		}
	}
}

// An import sets off no rule, and nor does taking it back; and an ID in it that is a word
// for a kind of place becomes another.
func TestAnImportSetsOffNoRules(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		base := "/notebooks/" + w.ws
		sub, target := w.owner.subnotebook(w.ws, "Here"), w.owner.subnotebook(w.ws, "Target")
		w.owner.make(w.ws, "notes", map[string]any{"title": "Soup", "subnotebook_id": sub, "tags": []string{"recipe"}})
		code, raw, _ := w.owner.download(base + "/export?subnotebook=" + sub)
		if code != 200 {
			t.Fatal(code)
		}
		w.owner.do("POST", "/me/rules", map[string]any{"notebookId": w.ws, "event": "tag", "eventValue": "recipe", "action": "move", "actionValue": target})
		w.owner.do("POST", "/me/rules", map[string]any{"notebookId": w.ws, "event": "unfiled", "action": "pin"})
		for _, word := range kinds {
			code, out := w.s.uploadFile(t, w.owner, base+"/imports", nil, "Here.zip", rezipped(t, raw, sub, word))
			if code != 201 {
				t.Fatalf("import = %d %v", code, out)
			}
			resp, did := w.owner.do("POST", base+"/imports/"+out["id"].(string), map[string]any{})
			if resp.StatusCode != 200 || did["notes"] != 1.0 {
				t.Fatalf("make = %d %v", resp.StatusCode, did)
			}
			_, note := w.owner.do("GET", base+"/notes/"+did["first"].(string), nil)
			if in := note["subnotebook_id"]; in == nil || in == target || in == sub || in == word || note["pinned_at"] != nil {
				t.Errorf("from a subnotebook called %q: %v", word, note)
			}
			if resp, _ := w.owner.do("GET", base+"/subnotebooks/"+word, nil); resp.StatusCode != 404 {
				t.Errorf("there is a subnotebook called %q", word)
			}
			w.owner.do("POST", base+"/imports/"+out["id"].(string)+"/undo", nil)
		}
		if runs := w.owner.runs("/me/agent-runs?rules=true"); len(runs) != 0 {
			t.Errorf("rules ran: %v", fmt.Sprint(runs))
		}
	})
}

// rezipped is an export with an ID in its preston.json put in the place of another.
func rezipped(t *testing.T, raw, id, by string) string {
	t.Helper()
	from, err := zip.NewReader(strings.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	to := zip.NewWriter(&out)
	for _, f := range from.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		all, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		if f.Name == "preston.json" {
			if all = bytes.ReplaceAll(all, []byte(`"`+id+`"`), []byte(`"`+by+`"`)); !json.Valid(all) || !bytes.Contains(all, []byte(`"`+by+`"`)) {
				t.Fatal("preston.json is not as it was thought to be")
			}
		}
		one, err := to.Create(f.Name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := one.Write(all); err != nil {
			t.Fatal(err)
		}
	}
	if err := to.Close(); err != nil {
		t.Fatal(err)
	}
	return out.String()
}
