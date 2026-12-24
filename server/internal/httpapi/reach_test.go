package httpapi

import (
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

var kinds = []string{places.All, places.Unfiled, places.Shared, places.Subnotebook}

// No row goes by a word for a kind of place, however it comes in.
func TestNoIDIsAKindOfPlace(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		sub := w.owner.subnotebook(w.ws, "Here")
		w.owner.push(w.ws, op("0000000000000001", "subnotebook", uuid.NewString(), map[string]any{"name": "Fine", "sort_key": "a4"}))
		for _, word := range kinds {
			for path, fields := range map[string]map[string]any{
				"subnotebooks": {"name": "Harmless"}, "notes": {"title": "Harmless", "subnotebook_id": sub},
				"note-templates": {"name": "Harmless"}, "folders": {"name": "Harmless"},
			} {
				fields["id"] = word
				if resp, raw := w.owner.request("POST", "/notebooks/"+w.ws+"/"+path, fields); resp.StatusCode != 400 {
					t.Errorf("%s called %q = %d %s", path, word, resp.StatusCode, raw)
				}
			}
			if resp, raw := w.owner.request("POST", "/notebooks/"+w.ws+"/sync/push", map[string]any{"schema": syncer.Schema,
				"ops": []any{op("0000000000000001", "subnotebook", word, map[string]any{"name": "Harmless", "sort_key": "a5"})}}); !strings.Contains(string(raw), `"rejected"`) {
				t.Errorf("pushed as %q = %d %s", word, resp.StatusCode, raw)
			}
			if resp, raw := w.owner.request("GET", "/notebooks/"+w.ws+"/subnotebooks/"+word, nil); resp.StatusCode != 404 {
				t.Errorf("pushed as %q = %d %s", word, resp.StatusCode, raw)
			}
			for _, ids := range []map[string]string{{"file_id": word, "version_id": uuid.NewString()}, {"file_id": uuid.NewString(), "version_id": word}} {
				if code, out := w.s.uploadFile(t, w.owner, "/notebooks/"+w.ws+"/file-uploads", ids, "a.txt", "a"); code != 400 {
					t.Errorf("uploaded as %v = %d %v", ids, code, out)
				}
			}
		}
	})
}

// Even were there a subnotebook by such a word, a token for it reaches only that.
func TestAKindOfPlaceIsNoID(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		for _, word := range kinds {
			plain := b.author.subnotebook(b.ws, "Plain")
			// Past every check, as it can't come in any more.
			tx, err := d.BeginTx(t.Context(), nil)
			if err != nil {
				t.Fatal(err)
			}
			var cols []string
			rows, err := tx.QueryContext(t.Context(), "SELECT * FROM subnotebooks WHERE id = '"+plain+"'")
			if err != nil {
				t.Fatal(err)
			}
			if cols, err = rows.Columns(); err != nil {
				t.Fatal(err)
			}
			_ = rows.Close()
			from := slices.Clone(cols)
			for i, c := range from {
				if c == "id" {
					from[i] = "'" + word + "'"
				}
			}
			if _, err := tx.ExecContext(t.Context(), "INSERT INTO subnotebooks ("+strings.Join(cols, ", ")+") SELECT "+strings.Join(from, ", ")+" FROM subnotebooks WHERE id = '"+plain+"'"); err != nil {
				t.Fatal(err)
			}
			if err := tx.Commit(); err != nil {
				t.Fatal(err)
			}
			there := map[string]any{"notebookId": b.ws, "place": places.Subnotebook, "subnotebookId": word}
			_, bot := b.s.bot(t, b.author, "Robin", there)
			for who, c := range map[string]*client{"token": b.s.token(t, b.author, true, there), "bot": bot} {
				for _, list := range []string{"notes", "subnotebooks", "note-templates", "files"} {
					resp, raw := c.request("GET", "/notebooks/"+b.ws+"/"+list, nil)
					for _, s := range b.list {
						if resp.StatusCode != 200 || strings.Contains(string(raw), s.word) {
							t.Errorf("a %s for a subnotebook called %q reads %s: %d %s", who, word, s.name, resp.StatusCode, raw)
						}
					}
				}
				if resp, raw := c.request("GET", "/notebooks/"+b.ws+"/subnotebooks/"+word, nil); resp.StatusCode != 200 {
					t.Errorf("its %s = %d %s", who, resp.StatusCode, raw)
				}
			}
			if _, err := d.ExecContext(t.Context(), "DELETE FROM subnotebooks WHERE id = '"+word+"'"); err != nil {
				t.Fatal(err)
			}
		}
	})
}

// What a token reaches is always said: nothing named is a mistake, and never everything.
func TestATokenSaysWhatItReaches(t *testing.T) {
	w := newTokenWorld(t, dbtest.Open(t))
	sub := w.owner.subnotebook(w.ws, "Here")
	whole := map[string]any{"notebookId": w.ws, "place": places.All}
	_, made := w.owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "places": []any{at(w.ws, sub)}})
	id := made["token"].(map[string]any)["id"].(string)
	for _, c := range []struct {
		says map[string]any
		want int
	}{
		{map[string]any{}, 400},
		{map[string]any{"notebookIds": []string{}, "places": []any{}}, 400},
		{map[string]any{"notebookIds": nil}, 400},
		{map[string]any{"allNotebooks": false}, 400},
		{map[string]any{"allNotebooks": true, "notebookIds": []string{w.ws}}, 400},
		{map[string]any{"places": []any{map[string]any{"notebookId": w.ws, "place": "subnotebook"}}}, 400},
		{map[string]any{"places": []any{map[string]any{"notebookId": w.ws, "place": "unfiled", "subnotebookId": sub}}}, 400},
		{map[string]any{"places": []any{map[string]any{"notebookId": w.ws, "place": sub}}}, 400},
		{map[string]any{"places": []any{map[string]any{"notebookId": w.ws, "place": ""}}}, 400},
		{map[string]any{"places": []any{whole}}, 200},
		{map[string]any{"allNotebooks": true}, 200},
	} {
		if resp, out := w.owner.do("PATCH", "/me/tokens/"+id, c.says); resp.StatusCode != c.want {
			t.Errorf("changed to %v = %d %v", c.says, resp.StatusCode, out)
		}
		body := map[string]any{"name": "Script", "canWrite": false}
		for k, v := range c.says {
			body[k] = v
		}
		if resp, out := w.owner.do("POST", "/me/tokens", body); resp.StatusCode != c.want && (c.want != 200 || resp.StatusCode != 201) {
			t.Errorf("made with %v = %d %v", c.says, resp.StatusCode, out)
		}
	}
	for _, tok := range w.owner.list("/me/tokens") {
		if _, some := tok["notebookIds"]; tok["allNotebooks"] == some {
			t.Errorf("a token = %v", tok)
		}
	}
}

// A guest's token names a notebook by who shares what the token reaches, and nobody else.
func TestATokenHearsWhoSharesItsPlaces(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		guest, other := b.people["editor"], b.people["notebook owner"]
		place := other.subnotebook(b.ws, "Zed")
		other.do("PUT", "/notebooks/"+b.ws+"/subnotebooks/"+place+"/people/"+guest.userID(), map[string]string{"role": "reader"})
		whole := guest.list("/notebooks")
		one := b.s.token(t, guest, false, at(b.ws, place)).list("/notebooks")
		two := b.s.token(t, guest, false, at(b.ws, b.subnotebook["subnotebook"])).list("/notebooks")
		name := func(list []map[string]any) string {
			for _, n := range list {
				if n["id"] == b.ws {
					return n["name"].(string)
				}
			}
			return ""
		}
		if a, b, all := name(one), name(two), name(whole); a == "" || b == "" || a == b || len(a) >= len(all) || len(b) >= len(all) {
			t.Errorf("for one place %q, for the other %q, for the guest %q", a, b, all)
		}
		// Nor does an export tell a guest what the notebook is called.
		if real := name(other.list("/notebooks")); real == "" || strings.Contains(guest.export(t, b.ws, ""), `"`+real+`"`) {
			t.Errorf("a guest's export names the notebook %q", real)
		}
	})
}
