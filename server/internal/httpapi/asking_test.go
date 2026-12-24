package httpapi

import (
	"context"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/llmtest"
)

type m = map[string]any

// models are settings with both models at one address.
func models(address, key string) m {
	one := m{"address": address, "model": "small", "key": key}
	return m{"answers": one, "meaning": one}
}

func TestAnAdminSetsTheLanguageModel(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		ann := s.browser(t)
		s.setup(t, ann)
		model, other := llmtest.New(t), llmtest.New(t)

		if resp, out := ann.do("GET", "/asking", nil); resp.StatusCode != 200 || out["answers"] != false || out["to"] != "" {
			t.Errorf("before there is one: %d %v", resp.StatusCode, out)
		}
		if resp, out := ann.do("PUT", "/asking/own", m{"on": true, "to": ""}); resp.StatusCode != 503 {
			t.Errorf("turned on with none: %d %v", resp.StatusCode, out)
		}
		resp, out := ann.do("POST", "/admin/asking/try", models(model.Address(), "sesame"))
		if resp.StatusCode != 200 || out["answers"].(m)["ok"] != true || out["meaning"].(m)["ok"] != true {
			t.Errorf("try: %d %v", resp.StatusCode, out)
		}
		if _, out := ann.do("GET", "/admin/asking", nil); out["answers"].(m)["address"] != "" {
			t.Errorf("a try was saved: %v", out)
		}
		if resp, out := ann.do("PUT", "/admin/asking", models("ftp://nas", "")); resp.StatusCode != 400 || out["field"] != "answers" {
			t.Errorf("a bad address: %d %v", resp.StatusCode, out)
		}

		resp, out = ann.do("PUT", "/admin/asking", models(model.Address(), "sesame"))
		if resp.StatusCode != 200 || out["answers"].(m)["keySaved"] != true || out["answers"].(m)["address"] != model.Address() {
			t.Fatalf("save: %d %v", resp.StatusCode, out)
		}
		raw, _, _ := s.st.InstanceSetting(context.Background(), "asking")
		if strings.Contains(raw, "sesame") || !strings.Contains(raw, "sealed:") {
			t.Errorf("the key is kept as %s", raw)
		}
		// The saved key goes with the server it was saved for, and to no other.
		model.Sent()
		if _, out := ann.do("POST", "/admin/asking/try", models(model.Address(), "")); out["answers"].(m)["ok"] != true {
			t.Errorf("try with the saved key: %v", out)
		}
		if keys := model.Keys(); keys[len(keys)-1] != "sesame" {
			t.Errorf("the saved key was not sent: %v", keys)
		}
		ann.do("POST", "/admin/asking/try", models(other.Address(), ""))
		for _, k := range other.Keys() {
			if k != "" {
				t.Errorf("the key went to another server: %q", k)
			}
		}
	})
}

func TestOnlyAnOwnerTurnsANotebookOn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		ann := s.browser(t)
		s.setup(t, ann)
		_, ws := ann.do("POST", "/notebooks", m{"name": "House"})
		house := ws["id"].(string)
		ben := s.join(t, ann, house, "ben@example.com", "Ben", "admin")
		model := llmtest.New(t)
		ann.do("PUT", "/admin/asking", models(model.Address(), ""))

		on := func(c *client, notebook string) (on, mine any) {
			t.Helper()
			_, out := c.do("GET", "/asking", nil)
			for _, n := range out["notebooks"].([]any) {
				if n := n.(m); n["id"] == notebook {
					return n["on"], n["mine"]
				}
			}
			return nil, nil
		}
		if is, mine := on(ann, house); is != false || mine != true {
			t.Errorf("at first: %v, %v", is, mine)
		}
		if resp, _ := ben.do("PUT", "/notebooks/"+house+"/asking", m{"on": true, "to": "127.0.0.1"}); resp.StatusCode != 403 {
			t.Errorf("an admin of the notebook = %d", resp.StatusCode)
		}
		if resp, _ := ann.do("PUT", "/notebooks/"+house+"/asking", m{"on": true, "to": "elsewhere"}); resp.StatusCode != 409 {
			t.Errorf("for a place it does not go = %d", resp.StatusCode)
		}
		if resp, out := ann.do("PUT", "/notebooks/"+house+"/asking", m{"on": true, "to": "127.0.0.1"}); resp.StatusCode != 204 {
			t.Fatalf("turn on = %d %v", resp.StatusCode, out)
		}
		if is, mine := on(ben, house); is != true || mine != false {
			t.Errorf("Ben sees %v, %v", is, mine)
		}
		// With the model on another computer it is off, for that is not what Ann agreed to.
		ann.do("PUT", "/admin/asking", models(strings.Replace(model.Address(), "127.0.0.1", "localhost", 1), ""))
		if is, _ := on(ann, house); is != false {
			t.Error("still on with the model somewhere else")
		}
		stranger := s.join(t, ann, ws2(t, ann), "cy@example.com", "Cy", "member")
		if resp, _ := stranger.do("PUT", "/notebooks/"+house+"/asking", m{"on": true, "to": "localhost"}); resp.StatusCode != 404 {
			t.Errorf("someone not in it = %d", resp.StatusCode)
		}
	})
}

func ws2(t *testing.T, c *client) string {
	t.Helper()
	_, ws := c.do("POST", "/notebooks", m{"name": "Other"})
	return ws["id"].(string)
}

// turnOn lets the model read a notebook, or for "" what only c sees.
func (c *client) turnOn(notebook string, on bool) {
	c.t.Helper()
	path := "/asking/own"
	if notebook != "" {
		path = "/notebooks/" + notebook + "/asking"
	}
	if resp, out := c.do("PUT", path, m{"on": on, "to": "127.0.0.1"}); resp.StatusCode != 204 {
		c.t.Fatalf("PUT %s = %d %v", path, resp.StatusCode, out)
	}
}

// close are the notes close in meaning to some words.
func (c *client) close(notebook, words string) (int, []string) {
	c.t.Helper()
	resp, out := c.do("POST", "/asking/close", m{"notebookId": notebook, "words": words})
	ids := []string{}
	items, _ := out["items"].([]any)
	for _, i := range items {
		ids = append(ids, i.(m)["noteId"].(string))
	}
	return resp.StatusCode, ids
}

func TestNotesAreFoundByWhatTheyMean(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		ann := s.browser(t)
		s.setup(t, ann)
		ws := ann.notebook(t, "House")
		note := func(title, body string) string {
			return ann.make(ws, "notes", m{"subnotebook_id": nil, "title": title, "body": body})
		}
		car := note("Tuesday", "Took the vehicle in.\n\nNew brakes and tires, 300.")
		soup := note("Sunday", "Onions, and an hour in the oven.")
		model := llmtest.New(t)
		ann.do("PUT", "/admin/asking", models(model.Address(), ""))
		ann.turnOn(ws, true)
		ann.turnOn("", true)
		read := func() string {
			t.Helper()
			model.Sent()
			if err := s.asking.ReadNow(context.Background()); err != nil {
				t.Fatal(err)
			}
			return strings.Join(model.Sent(), "\n---\n")
		}

		if sent := read(); !strings.Contains(sent, "New brakes") || !strings.Contains(sent, "Onions") {
			t.Errorf("read %q", sent)
		}
		if code, got := ann.close(ws, "car"); code != 200 || len(got) != 1 || got[0] != car {
			t.Errorf("close to car = %d %v", code, got)
		}
		_, out := ann.do("POST", "/asking/close", m{"notebookId": ws, "words": "garage brakes"})
		if first := out["items"].([]any)[0].(m); first["words"] != "New brakes and tires, 300." || !strings.HasPrefix(first["paragraph"].(string), "0.0.") {
			t.Errorf("the paragraph is %v", first)
		}

		// Nothing has changed, so nothing is sent; then only the passage that did.
		if sent := read(); sent != "" {
			t.Errorf("read again: %q", sent)
		}
		if resp, out := ann.do("PATCH", "/notebooks/"+ws+"/notes/"+soup, m{"title": "Dentist"}); resp.StatusCode != 200 {
			t.Fatalf("rename = %d %v", resp.StatusCode, out)
		}
		if sent := read(); !strings.Contains(sent, "Dentist") || strings.Contains(sent, "brakes") {
			t.Errorf("after a change: %q", sent)
		}

		// In the trash it is not found, and what it meant is let go of.
		ann.do("PATCH", "/notebooks/"+ws+"/notes/"+car, m{"deleted_at": "2026-12-01T10:00:00Z"})
		if _, got := ann.close(ws, "car"); strings.Contains(strings.Join(got, " "), car) {
			t.Error("found one in the trash")
		}
		ann.turnOn(ws, false)
		rows := 0
		if err := d.QueryRow("SELECT COUNT(*) FROM note_passages").Scan(&rows); err != nil || rows != 0 {
			t.Errorf("%d passages kept of a notebook that is off, %v", rows, err)
		}

		// When the model is out of order, that is said, and the search by words goes on.
		ann.turnOn(ws, true)
		model.Fail(500)
		if resp, out := ann.do("POST", "/asking/close", m{"notebookId": ws, "words": "car"}); resp.StatusCode != 503 || out["message"] == "" {
			t.Errorf("out of order = %d %v", resp.StatusCode, out)
		}
	})
}

// Who may have what sent, and find it: everyone in a notebook with a private subnotebook,
// notes in someone's Unfiled, and one taken back there.
func TestWhatIsSentObeysWhoSeesWhat(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		model := llmtest.New(t)
		owner := b.people["notebook owner"]
		owner.do("PUT", "/admin/asking", models(model.Address(), ""))
		all := maps.Clone(b.people)
		all["author"] = b.author

		// asks has someone ask for a word that one of the secrets says.
		asks := func(state, who string, x secret, may bool) {
			t.Helper()
			c := all[who]
			model.Sent()
			code, got := c.close(b.ws, x.word)
			want := 200
			if who == "outsider" {
				want = 404
			}
			if code != want {
				t.Errorf("%s, %s asks of %s: %d", state, who, x.name, code)
			}
			if has := slices.Contains(got, x.rows["note"]); has != may {
				t.Errorf("%s, %s asks of %s: found %v, want %v", state, who, x.name, has, may)
			}
			if sent := model.Sent(); who == "outsider" && len(sent) != 0 {
				t.Errorf("%s, %s asks of %s: sent %q", state, who, x.name, sent)
			}
		}
		read := func(state string, want func(secret) bool) {
			t.Helper()
			model.Sent()
			if err := b.s.asking.ReadNow(context.Background()); err != nil {
				t.Fatal(err)
			}
			sent := strings.Join(model.Sent(), "\n")
			for _, x := range b.list {
				if has := strings.Contains(sent, x.word); has != want(x) {
					t.Errorf("%s: %s was sent to be read: %v", state, x.name, has)
				}
			}
		}
		never := func(secret) bool { return false }

		read("off", never)
		if code, _ := owner.close(b.ws, "Quillfish"); code != 403 {
			t.Errorf("off, the owner asks: %d", code)
		}
		if sent := model.Sent(); len(sent) != 0 {
			t.Errorf("off, and sent %q", sent)
		}

		// The notebook's owner alone can't have sent what they don't see.
		owner.turnOn(b.ws, true)
		read("the notebook is on", never)
		for who := range all {
			for _, x := range b.list {
				asks("the notebook is on", who, x, false)
			}
		}

		b.author.turnOn("", true)
		read("the author's own is on", func(secret) bool { return true })
		for who := range all {
			for _, x := range b.list {
				asks("the author's own is on", who, x, who == "author" || slices.Contains(x.seen, who))
			}
		}

		// Someone taken out of the private subnotebook, and out of the notebook.
		private := b.list[0]
		reader := b.people["reader"]
		if resp, _ := b.author.do("DELETE", "/notebooks/"+b.ws+"/subnotebooks/"+b.subnotebook["subnotebook"]+"/people/"+reader.userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("taking the reader out = %d", resp.StatusCode)
		}
		asks("taken out of the subnotebook", "reader", private, false)
		editor := b.people["member who edits"]
		if resp, _ := owner.do("DELETE", "/notebooks/"+b.ws+"/members/"+editor.userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("taking the member out = %d", resp.StatusCode)
		}
		if code, got := editor.close(b.ws, private.word); code != 404 || len(got) != 0 {
			t.Errorf("a removed member = %d %v", code, got)
		}
		// Asking of the private subnotebook tells nobody that it is there.
		member := b.people["member"]
		resp, hidden := member.do("POST", "/asking/close", m{"notebookId": b.ws, "words": "x", "subnotebookId": b.subnotebook["subnotebook"]})
		none, gone := member.do("POST", "/asking/close", m{"notebookId": b.ws, "words": "x", "subnotebookId": uuid.NewString()})
		if resp.StatusCode != 404 || none.StatusCode != 404 || hidden["message"] != gone["message"] {
			t.Errorf("a hidden subnotebook: %d %v; one that never was: %d %v", resp.StatusCode, hidden, none.StatusCode, gone)
		}
		// A bot's token does none of it.
		_, made := b.author.do("POST", "/me/tokens", m{"name": "Bot", "canWrite": true})
		if code, body := asToken(t, b.s, made["secret"].(string), "POST", "/asking/close", `{"notebookId":"`+b.ws+`","words":"Quillfish"}`); code != 403 {
			t.Errorf("a token = %d %s", code, body)
		}
		// Off again, nothing is.
		owner.turnOn(b.ws, false)
		model.Sent()
		if code, _ := b.author.close(b.ws, private.word); code != 403 || len(model.Sent()) != 0 {
			t.Errorf("off again = %d", code)
		}
	})
}
