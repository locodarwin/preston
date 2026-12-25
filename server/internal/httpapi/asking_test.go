package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/asking"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/speechtest"
	"github.com/locodarwin/preston/server/internal/store"
)

type m = map[string]any

// speechAt is a server for speech as an admin types it.
func speechAt(address, key string) m { return m{"address": address, "model": "whisper-1", "key": key} }

// said is the text of what came in lines.
func said(raw []byte) string {
	out := ""
	for line := range strings.Lines(string(raw)) {
		var x struct{ Text string }
		if json.Unmarshal([]byte(line), &x) == nil {
			out += x.Text
		}
	}
	return out
}

// turnOn lets voice notes in a notebook be sent, or for "" what only c sees.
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

// Turning a recording into text sends only what may be sent, and nothing about it.
func TestARecordingIsTurnedIntoText(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		ann := s.browser(t)
		s.setup(t, ann)
		ws := ann.notebook(t, "House")
		ben := s.join(t, ann, ws, "ben@example.com", "Ben", "admin")
		note := ann.make(ws, "notes", m{"subnotebook_id": nil, "title": "Diary", "body": ""})
		attach := func(name, bytes string) string {
			t.Helper()
			code, up := s.uploadFile(t, ann, "/notebooks/"+ws+"/notes/"+note+"/attachments", nil, name, bytes)
			if code != 201 {
				t.Fatalf("upload = %d %v", code, up)
			}
			return up["id"].(string)
		}
		sound, text := attach("Doctor Tuesday.m4a", "the sound"), attach("plain.txt", "words")
		hear := func(c *client, id string) (int, string, string) {
			t.Helper()
			resp, raw := c.request("POST", "/notebooks/"+ws+"/attachments/"+id+"/words", nil)
			return resp.StatusCode, said(raw), string(raw)
		}
		if code, _, raw := hear(ann, sound); code != 503 {
			t.Errorf("with none set: %d %s", code, raw)
		}
		server := speechtest.New(t)
		one := m{"address": server.Address() + "/audio/transcriptions", "model": "whisper-1", "key": "sesame"}
		if _, out := ann.do("POST", "/admin/asking/try", one); out["ok"] != true {
			t.Errorf("try: %v", out)
		}
		if resp, out := ann.do("PUT", "/admin/asking", one); resp.StatusCode != 200 || out["address"] != server.Address() {
			t.Fatalf("save: %d %v", resp.StatusCode, out)
		}
		if _, out := ann.do("GET", "/asking", nil); out["speech"] != true || out["to"] != "127.0.0.1" {
			t.Errorf("for a person: %v", out)
		}
		server.Heard()
		server.Say(" Call the <b>dentist</b>.\u0007\nThen rest. ")
		// Off for the notebook, and on for that but not for Ann's Unfiled.
		if code, _, raw := hear(ann, sound); code != 403 {
			t.Errorf("off: %d %s", code, raw)
		}
		ann.turnOn(ws, true)
		if code, _, raw := hear(ann, sound); code != 403 {
			t.Errorf("not for Unfiled: %d %s", code, raw)
		}
		ann.turnOn("", true)
		// Someone else doesn't see the note, and it is as if there were none.
		if code, _, _ := hear(ben, sound); code != 404 {
			t.Errorf("Ben: %d", code)
		}
		if code, _, _ := hear(ann, text); code != 400 {
			t.Errorf("a text file: %d", code)
		}
		if sent := server.Heard(); len(sent) != 0 {
			t.Fatalf("sent %q", sent)
		}
		if code, text, raw := hear(ann, sound); code != 200 || text != "Call the <b>dentist</b>.\nThen rest." {
			t.Errorf("%d %q %s", code, text, raw)
		}
		if sent := server.Heard(); len(sent) != 1 || sent[0] != "recording.m4a the sound" {
			t.Errorf("sent %q", sent)
		}
		if keys := server.Keys(); keys[len(keys)-1] != "sesame" {
			t.Errorf("keys %v", keys)
		}
		server.Fail(500)
		if code, _, raw := hear(ann, sound); code != 503 || !strings.Contains(raw, "speech server") {
			t.Errorf("out of order: %d %s", code, raw)
		}
		server.Fail(0)
		ann.turnOn(ws, false)
		if code, _, _ := hear(ann, sound); code != 403 {
			t.Errorf("off again: %d", code)
		}
	})
}

func TestAnAdminSetsTheSpeechServer(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		ann := s.browser(t)
		s.setup(t, ann)
		server, other := speechtest.New(t), speechtest.New(t)

		if resp, out := ann.do("GET", "/asking", nil); resp.StatusCode != 200 || out["speech"] != false || out["to"] != "" {
			t.Errorf("before there is one: %d %v", resp.StatusCode, out)
		}
		if resp, out := ann.do("PUT", "/asking/own", m{"on": true, "to": ""}); resp.StatusCode != 503 {
			t.Errorf("turned on with none: %d %v", resp.StatusCode, out)
		}
		if resp, out := ann.do("POST", "/admin/asking/try", speechAt(server.Address(), "sesame")); resp.StatusCode != 200 || out["ok"] != true {
			t.Errorf("try: %d %v", resp.StatusCode, out)
		}
		if _, out := ann.do("GET", "/admin/asking", nil); out["address"] != "" {
			t.Errorf("a try was saved: %v", out)
		}
		if resp, out := ann.do("PUT", "/admin/asking", speechAt("ftp://nas", "")); resp.StatusCode != 400 || out["field"] != "address" {
			t.Errorf("a bad address: %d %v", resp.StatusCode, out)
		}

		resp, out := ann.do("PUT", "/admin/asking", speechAt(server.Address(), "sesame"))
		if resp.StatusCode != 200 || out["keySaved"] != true || out["address"] != server.Address() {
			t.Fatalf("save: %d %v", resp.StatusCode, out)
		}
		raw, _, _ := s.st.InstanceSetting(context.Background(), "asking")
		if strings.Contains(raw, "sesame") || !strings.Contains(raw, "sealed:") {
			t.Errorf("the key is kept as %s", raw)
		}
		// The saved key goes with the server it was saved for, and to no other.
		if _, out := ann.do("POST", "/admin/asking/try", speechAt(server.Address(), "")); out["ok"] != true {
			t.Errorf("try with the saved key: %v", out)
		}
		if keys := server.Keys(); keys[len(keys)-1] != "sesame" {
			t.Errorf("the saved key was not sent: %v", keys)
		}
		ann.do("POST", "/admin/asking/try", speechAt(other.Address(), ""))
		if keys := other.Keys(); len(keys) != 1 || keys[0] != "" {
			t.Errorf("the key went to another server: %q", keys)
		}
		// Emptied, there is none again.
		if resp, out := ann.do("PUT", "/admin/asking", m{"address": "", "model": ""}); resp.StatusCode != 200 || out["keySaved"] != false {
			t.Errorf("emptied: %d %v", resp.StatusCode, out)
		}
		if raw, _, _ := s.st.InstanceSetting(context.Background(), "asking"); strings.Contains(raw, "sealed:") {
			t.Errorf("the key is still kept: %s", raw)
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
		server := speechtest.New(t)
		ann.do("PUT", "/admin/asking", speechAt(server.Address(), ""))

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
		// With the server on another computer it is off, for that is not what Ann agreed to.
		ann.do("PUT", "/admin/asking", speechAt(strings.Replace(server.Address(), "127.0.0.1", "localhost", 1), ""))
		if is, _ := on(ann, house); is != false {
			t.Error("still on with the server somewhere else")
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

// Who may have a recording sent: everyone in a notebook with a private subnotebook, notes in
// someone's Unfiled, and one taken back there.
func TestWhatIsSentObeysWhoSeesWhat(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		server := speechtest.New(t)
		owner := b.people["notebook owner"]
		owner.do("PUT", "/admin/asking", speechAt(server.Address(), ""))
		b.s.asking.AsOftenAsTheyLike()
		all := maps.Clone(b.people)
		all["author"] = b.author
		sounds := map[string]string{}
		for _, x := range b.list {
			code, up := b.s.uploadFile(t, b.author, "/notebooks/"+b.ws+"/notes/"+x.rows["note"]+"/attachments", nil, "x.m4a", x.word)
			if code != 201 {
				t.Fatalf("upload = %d %v", code, up)
			}
			sounds[x.name] = up["id"].(string)
		}
		words := func(id string) string { return "/notebooks/" + b.ws + "/attachments/" + id + "/words" }

		// hears has someone turn the recording in one of the secrets into text.
		hears := func(state, who string, x secret, on bool) {
			t.Helper()
			server.Heard()
			resp, raw := all[who].request("POST", words(sounds[x.name]), nil)
			_, none := all[who].request("POST", words(uuid.NewString()), nil)
			sees := who == "author" || slices.Contains(x.seen, who)
			switch {
			case !sees && (resp.StatusCode != 404 || string(raw) != string(none)):
				t.Errorf("%s, %s, %s: %d %s, and of none: %s", state, who, x.name, resp.StatusCode, raw, none)
			case sees && on && (resp.StatusCode != 200 || said(raw) != "ready"):
				t.Errorf("%s, %s, %s: %d %s", state, who, x.name, resp.StatusCode, raw)
			case sees && !on && resp.StatusCode != 403:
				t.Errorf("%s, %s, %s, which is off: %d %s", state, who, x.name, resp.StatusCode, raw)
			}
			if sent := server.Heard(); (len(sent) == 1) != (sees && on) {
				t.Errorf("%s, %s, %s: sent %q", state, who, x.name, sent)
			}
		}
		everyone := func(state string, on bool) {
			t.Helper()
			for who := range all {
				for _, x := range b.list {
					hears(state, who, x, on)
				}
			}
		}
		everyone("off", false)
		// The notebook's owner alone can't have sent what they don't see.
		owner.turnOn(b.ws, true)
		everyone("the notebook is on", false)
		b.author.turnOn("", true)
		everyone("the author's own is on", true)

		// Someone taken out of the private subnotebook.
		private := b.list[0]
		if resp, _ := b.author.do("DELETE", "/notebooks/"+b.ws+"/subnotebooks/"+b.subnotebook["subnotebook"]+"/people/"+b.people["reader"].userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("taking the reader out = %d", resp.StatusCode)
		}
		private.seen = slices.DeleteFunc(slices.Clone(private.seen), func(who string) bool { return who == "reader" })
		hears("taken out of the subnotebook", "reader", private, true)
		// A bot's token does none of it.
		server.Heard()
		_, made := b.author.do("POST", "/me/tokens", m{"name": "Bot", "canWrite": true, "allNotebooks": true})
		if code, body := asToken(t, b.s, made["secret"].(string), "POST", words(sounds[private.name]), ""); code != 403 || len(server.Heard()) != 0 {
			t.Errorf("a token = %d %s", code, body)
		}
		// In the trash, and off again, nothing is.
		b.author.do("PATCH", "/notebooks/"+b.ws+"/notes/"+private.rows["note"], m{"deleted_at": "2026-12-01T10:00:00Z"})
		if resp, _ := b.author.request("POST", words(sounds[private.name]), nil); resp.StatusCode < 400 || len(server.Heard()) != 0 {
			t.Errorf("in the trash = %d", resp.StatusCode)
		}
		owner.turnOn(b.ws, false)
		hears("off again", "author", b.list[1], false)
	})
}

// What was said is in no log, whatever goes wrong, and neither is a key.
func TestNothingThatWasSaidIsLogged(t *testing.T) {
	d := dbtest.Open(t)
	var logged bytes.Buffer
	log := slog.New(slog.NewTextHandler(&logged, &slog.HandlerOptions{Level: slog.LevelDebug}))
	s := newServerWith(t, d, func(deps *Deps) {
		deps.Asking = asking.New(store.New(d), deps.Sync, log, asking.Config{Secrets: keyfile.At(t.TempDir()), Files: deps.Files})
		deps.Log = log
	})
	ann := s.browser(t)
	s.setup(t, ann)
	ws := ann.notebook(t, "House")
	note := ann.make(ws, "notes", m{"subnotebook_id": nil, "title": "Diary", "body": ""})
	_, up := s.uploadFile(t, ann, "/notebooks/"+ws+"/notes/"+note+"/attachments", nil, "x.m4a", "plumbago")
	server := speechtest.New(t)
	server.Say("The plumbago blooms.")
	ann.do("PUT", "/admin/asking", speechAt(server.Address(), "sesame"))
	ann.turnOn(ws, true)
	ann.turnOn("", true)
	for _, status := range []int{0, 400, 500} {
		server.Fail(status)
		ann.request("POST", "/notebooks/"+ws+"/attachments/"+up["id"].(string)+"/words", nil)
	}
	if text := strings.ToLower(logged.String()); strings.Contains(text, "plumbago") || strings.Contains(text, "sesame") || !strings.Contains(text, "did not turn") {
		t.Errorf("the log says %s", text)
	}
}

// Stopping ends the request, and with it what the server is doing.
func TestStoppingEndsTheListening(t *testing.T) {
	s := newAuthServer(t)
	ann := s.browser(t)
	s.setup(t, ann)
	ws := ann.notebook(t, "House")
	note := ann.make(ws, "notes", m{"subnotebook_id": nil, "title": "Diary", "body": ""})
	_, up := s.uploadFile(t, ann, "/notebooks/"+ws+"/notes/"+note+"/attachments", nil, "x.m4a", "sound")
	began, over := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(began)
		<-r.Context().Done()
		close(over)
	}))
	defer server.Close()
	ann.do("PUT", "/admin/asking", speechAt(server.URL, ""))
	ann.turnOn(ws, true)
	ann.turnOn("", true)

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go func() {
		<-began
		stop()
	}()
	req, _ := http.NewRequestWithContext(ctx, "POST", ann.base+"/notebooks/"+ws+"/attachments/"+up["id"].(string)+"/words", nil)
	req.Header.Set("Origin", ann.origin)
	if resp, err := ann.http.Do(req); err == nil {
		_ = resp.Body.Close()
		t.Fatalf("answered with %d", resp.StatusCode)
	}
	select {
	case <-over:
	case <-time.After(10 * time.Second):
		t.Error("the server was not told to stop")
	}
}
