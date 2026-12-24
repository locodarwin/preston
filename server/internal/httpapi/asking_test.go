package httpapi

import (
	"context"
	"strings"
	"testing"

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
