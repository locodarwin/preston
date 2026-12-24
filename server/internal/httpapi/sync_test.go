package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// syncQ names the schema in a read, as the app does.
var syncQ = "schema=" + strconv.Itoa(syncer.Schema)

func hlcNow(node string) string {
	return fmt.Sprintf("%013d-%04x-%s", time.Now().UnixMilli(), 0, node)
}

func TestSyncOverHTTPAndSocket(t *testing.T) {
	s := newAuthServer(t)
	phone := s.browser(t)
	s.setup(t, phone)
	_, list := phone.doList("GET", "/notebooks")
	ws := list[0]["id"].(string)

	// The laptop is the same person, signed in by email.
	laptop := s.browser(t)
	laptop.do("POST", "/auth/magic-link", map[string]string{"email": "shawn@example.com"})
	laptop.do("POST", "/auth/magic-link/verify", map[string]string{"token": s.mail.token(t)})

	// The laptop listens on the socket.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	header := http.Header{"Origin": {laptop.origin}}
	for _, c := range laptop.http.Jar.Cookies(mustURL(s.URL)) {
		header.Add("Cookie", c.Name+"="+c.Value)
	}
	sock, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.URL, "http")+"/api/v1/sync/ws", &websocket.DialOptions{HTTPHeader: header})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = sock.CloseNow() }()
	read := func() map[string]any {
		t.Helper()
		_, raw, err := sock.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		return m
	}
	if m := read(); m["type"] != "hello" {
		t.Fatalf("first message = %v", m)
	}

	// The phone creates a subnotebook.
	subnotebook := uuid.NewString()
	resp, body := phone.do("POST", "/notebooks/"+ws+"/sync/push", map[string]any{"schema": syncer.Schema, "ops": []any{map[string]any{
		"opId": uuid.NewString(), "entity": "subnotebook", "id": subnotebook, "hlc": hlcNow("phone"),
		"fields": map[string]any{"name": "The storm", "sort_key": "a0"},
	}}})
	if resp.StatusCode != 200 || body["seq"] != float64(1) {
		t.Fatalf("push = %d %v", resp.StatusCode, body)
	}

	// The laptop is poked and pulls it.
	if m := read(); m["type"] != "poke" || m["notebook"] != ws || m["seq"] != float64(1) {
		t.Fatalf("poke = %v", m)
	}
	// An app that names no schema, or another, reloads before it reads.
	for _, q := range []string{"", "?schema=" + strconv.Itoa(syncer.Schema-1)} {
		if resp, body := laptop.do("GET", "/notebooks/"+ws+"/sync/bootstrap"+q, nil); resp.StatusCode != 426 || body["error"] != "update_required" {
			t.Fatalf("bootstrap%s: %d %v", q, resp.StatusCode, body)
		}
		if resp, body := laptop.do("GET", "/notebooks/"+ws+"/sync/changes?after=0"+strings.Replace(q, "?", "&", 1), nil); resp.StatusCode != 426 || body["error"] != "update_required" {
			t.Fatalf("changes%s: %d %v", q, resp.StatusCode, body)
		}
	}
	_, snap := laptop.do("GET", "/notebooks/"+ws+"/sync/bootstrap?"+syncQ, nil)
	epoch, _ := snap["epoch"].(string)
	if snap["seq"] != float64(1) || len(besidesTemplates(snap)) != 1 || epoch == "" {
		t.Fatalf("bootstrap = %v", snap)
	}
	_, changes := laptop.do("GET", "/notebooks/"+ws+"/sync/changes?"+syncQ+"&after=0&epoch="+url.QueryEscape(epoch), nil)
	got := changes["changes"].([]any)
	if len(got) != 1 || got[0].(map[string]any)["fields"].(map[string]any)["name"] != "The storm" {
		t.Fatalf("changes = %v", changes)
	}
	// A device without the epoch (or with another) bootstraps again.
	for _, q := range []string{"", "&epoch=restored"} {
		if resp, body := laptop.do("GET", "/notebooks/"+ws+"/sync/changes?"+syncQ+"&after=0"+q, nil); resp.StatusCode != 410 || body["error"] != "gone" {
			t.Fatalf("pull with epoch %q = %d %v, want 410 gone", q, resp.StatusCode, body)
		}
	}

	// An app of another version is refused before anything is applied.
	oldPush := func(schema any) map[string]any {
		push := map[string]any{"ops": []any{map[string]any{
			"opId": uuid.NewString(), "entity": "subnotebook", "id": subnotebook, "hlc": hlcNow("phone"),
			"fields": map[string]any{"name": "Changed by an old app"},
		}}}
		if schema != nil {
			push["schema"] = schema
		}
		return push
	}
	if resp, body := phone.do("POST", "/notebooks/"+ws+"/sync/push", oldPush(syncer.Schema+1)); resp.StatusCode != 426 || body["error"] != "update_required" {
		t.Fatalf("push from schema %d = %d %v, want 426 update_required", syncer.Schema+1, resp.StatusCode, body)
	}
	// Nor one made on a copy from before the server was restored from a backup,
	// which the server says itself, also to someone signed out by that.
	if _, state := s.browser(t).do("GET", "/auth/state", nil); state["epoch"] != epoch {
		t.Fatalf("state = %v, want the epoch %q", state, epoch)
	}
	// Nor one from a device that is ahead: the database is an older one put back.
	for name, value := range map[string]any{"epoch": "before", "seq": 2} {
		stale := oldPush(syncer.Schema)
		stale[name] = value
		if resp, body := phone.do("POST", "/notebooks/"+ws+"/sync/push", stale); resp.StatusCode != 410 || body["error"] != "gone" {
			t.Fatalf("push with %s %v = %d %v, want 410 gone", name, value, resp.StatusCode, body)
		}
	}
	if _, snap := laptop.do("GET", "/notebooks/"+ws+"/sync/bootstrap?"+syncQ, nil); snap["seq"] != float64(1) {
		t.Fatalf("a refused push changed the notebook: %v", snap)
	}
	// Signing the laptop out closes its socket.
	laptop.do("POST", "/auth/sign-out", nil)
	if _, _, err := sock.Read(ctx); err == nil {
		t.Fatal("the socket stayed open after signing out")
	}

	// Strangers learn nothing about the notebook.
	stranger := s.browser(t)
	if resp, _ := stranger.do("GET", "/notebooks/"+ws+"/sync/bootstrap?"+syncQ, nil); resp.StatusCode != 401 {
		t.Fatalf("signed-out bootstrap = %d", resp.StatusCode)
	}

	// One that names no version is told the same.
	if resp, body := phone.do("POST", "/notebooks/"+ws+"/sync/push", oldPush(nil)); resp.StatusCode != 426 || body["error"] != "update_required" {
		t.Fatalf("push with no schema = %d %v, want update_required", resp.StatusCode, body)
	}
}

func TestAttachmentsUploadAndDownload(t *testing.T) {
	s := newAuthServer(t)
	c := s.browser(t)
	s.setup(t, c)
	_, list := c.doList("GET", "/notebooks")
	ws := list[0]["id"].(string)
	note := c.note(ws, "", "With files")

	upload := func(name, ctype string, body []byte) (*http.Response, map[string]any) {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename=%q`, name))
		h.Set("Content-Type", ctype)
		part, _ := mw.CreatePart(h)
		_, _ = part.Write(body)
		_ = mw.Close()
		req, _ := http.NewRequest("POST", c.base+"/notebooks/"+ws+"/notes/"+note+"/attachments", &buf)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("Origin", c.origin)
		resp, err := c.http.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp, out
	}

	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 64)...)
	resp, row := upload("../../photo.png", "image/png", png)
	if resp.StatusCode != 201 {
		t.Fatalf("upload = %d %v", resp.StatusCode, row)
	}
	fields := row["fields"].(map[string]any)
	if fields["filename"] != "photo.png" || fields["size"] != float64(len(png)) || fields["mime"] != "image/png" {
		t.Fatalf("attachment row = %v", fields)
	}

	download := func(id string) *http.Response {
		req, _ := http.NewRequest("GET", c.base+"/notebooks/"+ws+"/attachments/"+id+"/file", nil)
		resp, err := c.http.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp
	}
	got := download(row["id"].(string))
	if got.StatusCode != 200 || got.Header.Get("Content-Type") != "image/png" ||
		!strings.HasPrefix(got.Header.Get("Content-Disposition"), "inline") ||
		!strings.Contains(got.Header.Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("image download headers = %d %v", got.StatusCode, got.Header)
	}

	// The browser asks again each time it is shown, and is told in a word that what it has
	// is good, for as long as this person may see it.
	again := func(who *client, tag string) int {
		req, _ := http.NewRequest("GET", who.base+"/notebooks/"+ws+"/attachments/"+row["id"].(string)+"/file", nil)
		req.Header.Set("If-None-Match", tag)
		resp, err := who.http.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	tag := got.Header.Get("ETag")
	if got.Header.Get("Cache-Control") != "private, no-cache" || tag == "" || again(c, tag) != 304 || again(c, `"other"`) != 200 {
		t.Fatalf("caching = %v", got.Header)
	}
	if code := again(s.browser(t), tag); code != 401 {
		t.Fatalf("someone signed out who has the tag = %d, want 401", code)
	}

	// An SVG shows, under a policy that runs and loads nothing.
	_, svgRow := upload("flow.svg", "image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><image href="/api/v1/me"/></svg>`))
	got = download(svgRow["id"].(string))
	if csp := got.Header.Get("Content-Security-Policy"); got.Header.Get("Content-Type") != "image/svg+xml" ||
		!strings.HasPrefix(got.Header.Get("Content-Disposition"), "inline") ||
		!strings.Contains(csp, "sandbox") || !strings.Contains(csp, "default-src 'none'") || strings.Contains(csp, "img-src") {
		t.Fatalf("svg download headers = %v", got.Header)
	}

	// An HTML file never renders as a page.
	_, row = upload("page.html", "text/html", []byte("<script>alert(1)</script>"))
	got = download(row["id"].(string))
	if got.Header.Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(got.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("html download headers = %v", got.Header)
	}

	// Strangers cannot fetch it.
	stranger := s.browser(t)
	req, _ := http.NewRequest("GET", stranger.base+"/notebooks/"+ws+"/attachments/"+row["id"].(string)+"/file", nil)
	r2, _ := stranger.http.Do(req)
	if r2.StatusCode != 401 {
		t.Fatalf("stranger download = %d", r2.StatusCode)
	}

	// Too large is refused with a clear message.
	resp, body := upload("big.bin", "application/octet-stream", make([]byte, MaxUpload+10))
	if resp.StatusCode != http.StatusRequestEntityTooLarge || body["message"] == "" {
		t.Fatalf("oversize upload = %d %v", resp.StatusCode, body)
	}
}

// A note's versions: its text as it was, and who left it so, to whoever sees the
// note.
func TestNoteVersionsOverHTTP(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		subnotebook := w.owner.subnotebook(w.ws, "Garden")
		note := w.owner.note(w.ws, subnotebook, "The storm")
		at := "/notebooks/" + w.ws + "/notes/" + note
		if code, out := tokenCall(t, w.s, w.changer, "PATCH", at, `{"title":"The flood","body":"It rained."}`, nil); code != 200 || out["body"] != "It rained." {
			t.Fatalf("patch = %d %v", code, out)
		}
		if resp, versions := w.owner.doList("GET", at+"/versions"); resp.StatusCode != 200 || len(versions) == 0 || versions[0]["actorName"] != "Shawn" {
			t.Fatalf("versions = %d %v", resp.StatusCode, versions)
		}
		code, named := tokenCall(t, w.s, w.changer, "POST", at+"/versions", `{"name":"Before the flood"}`, nil)
		if code != 201 || named["name"] != "Before the flood" || named["body"] != "It rained." {
			t.Fatalf("name it now = %d %v", code, named)
		}
		one := at + "/versions/" + named["id"].(string)
		if code, out := tokenCall(t, w.s, w.changer, "PATCH", one, `{}`, nil); code != 400 {
			t.Errorf("a name left out = %d %v", code, out)
		}
		if code, out := tokenCall(t, w.s, w.changer, "PATCH", one, `{"name":""}`, nil); code != 200 || out["name"] != nil {
			t.Errorf("take its name off = %d %v", code, out)
		}
		guest := w.s.join(t, w.owner, w.ws, "gus@example.com", "Gus", "guest")
		if resp, _ := guest.do("GET", at+"/versions", nil); resp.StatusCode != 404 {
			t.Errorf("a guest without the subnotebook reads its versions = %d", resp.StatusCode)
		}
	})
}

// A push that finds the database taken is told when to try again, and is
// refused nothing: the app keeps the edits and sends them then.
func TestAPushToABusyDatabaseIsPutOff(t *testing.T) {
	ctx := t.Context()
	url := "sqlite://" + filepath.Join(t.TempDir(), "preston.db")
	d, err := db.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.Close() }()
	if _, err := d.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	s := newServerOn(t, d)
	c := s.browser(t)
	s.setup(t, c)
	_, ws := c.do("POST", "/notebooks", map[string]string{"name": "Team"})
	push := map[string]any{"schema": syncer.Schema, "ops": []any{map[string]any{
		"opId": uuid.NewString(), "entity": "subnotebook", "id": uuid.NewString(), "hlc": hlcNow("phone"),
		"fields": map[string]any{"name": "The storm", "sort_key": "a0"},
	}}}
	other, err := db.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = other.Close() }()
	held, err := other.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, body := c.do("POST", "/notebooks/"+ws["id"].(string)+"/sync/push", push)
	if resp.StatusCode != http.StatusServiceUnavailable || resp.Header.Get("Retry-After") == "" || body["error"] != "unavailable" {
		t.Errorf("a push meanwhile = %d %v", resp.StatusCode, body)
	}
	if err := held.Rollback(); err != nil {
		t.Fatal(err)
	}
	if resp, body := c.do("POST", "/notebooks/"+ws["id"].(string)+"/sync/push", push); resp.StatusCode != http.StatusOK || body["results"].([]any)[0].(map[string]any)["status"] != "applied" {
		t.Errorf("sent again = %d %v", resp.StatusCode, body)
	}
}
