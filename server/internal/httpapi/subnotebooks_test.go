package httpapi

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A subnotebook of a member's, from inviting someone to it to giving it away.
func TestSubnotebooksOverHTTP(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, lib := owner.do("POST", "/notebooks", map[string]string{"name": "Harbor Press"})
		ws := lib["id"].(string)
		ana := s.join(t, owner, ws, "ana@example.com", "Ana", "member")
		ben := s.join(t, owner, ws, "ben@example.com", "Ben", "member")
		subnotebook := ana.subnotebook(ws, "The Lighthouse")
		at := "/notebooks/" + ws + "/subnotebooks/" + subnotebook
		ok := func(c *client, method, path string, body any, want int) map[string]any {
			t.Helper()
			resp, out := c.do(method, path, body)
			if resp.StatusCode != want {
				t.Fatalf("%s %s = %d %v, want %d", method, path, resp.StatusCode, out, want)
			}
			return out
		}
		roles := func(c *client) string {
			t.Helper()
			resp, list := c.doList("GET", at+"/people")
			if resp.StatusCode != 200 {
				t.Fatalf("people = %d", resp.StatusCode)
			}
			var out []string
			for _, p := range list {
				out = append(out, fmt.Sprint(p["name"], " ", p["role"]))
			}
			slices.Sort(out)
			return strings.Join(out, ", ")
		}

		// Someone new gets an email that names the subnotebook and not the notebook.
		inv := ok(ana, "POST", at+"/invites", map[string]string{"email": "cleo@example.com", "role": "commenter"}, 201)
		if text := s.mail.lastText(); !strings.Contains(text, "The Lighthouse") || strings.Contains(text, "Harbor Press") {
			t.Fatalf("the invitation says %s", text)
		}
		token := s.mail.token(t)
		preview := ok(owner, "POST", "/invites/preview", map[string]string{"token": token}, 200)
		if preview["notebookName"] != "" || preview["subnotebookName"] != "The Lighthouse" || preview["subnotebookRole"] != "commenter" {
			t.Fatalf("its preview is %v", preview)
		}
		if _, list := ana.doList("GET", at+"/invites"); len(list) != 1 || list[0]["id"] != inv["id"] {
			t.Fatalf("the subnotebook's invitations are %v", list)
		}
		if resp, _ := ben.do("GET", at+"/invites", nil); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("an editor reads the invitations: %d", resp.StatusCode)
		}
		cleo := s.browser(t)
		if got := ok(cleo, "POST", "/invites/accept", map[string]string{"token": token, "name": "Cleo"}, 200); got["signedIn"] != true || got["subnotebookId"] != subnotebook {
			t.Fatalf("accept = %v", got)
		}
		_, libs := cleo.doList("GET", "/notebooks")
		if said := fmt.Sprint(libs); len(libs) != 2 || !strings.Contains(said, "Shared by Ana") || strings.Contains(strings.ToLower(said), "harbor") {
			t.Fatalf("a guest is shown %v", libs)
		}
		// Someone in the notebook already is only given the role.
		ok(ana, "POST", at+"/invites", map[string]string{"email": "cleo@example.com", "role": "editor"}, 204)
		if got := roles(ana); got != "Ana owner, Ben editor, Cleo editor, Shawn owner" && got != "Ana owner, Ben editor, Cleo editor, Shawn editor" {
			t.Fatalf("in the subnotebook are %s", got)
		}

		// Private: the owner sees first who would lose it, and only the owner
		// may do it.
		if resp, _ := owner.do("PUT", at+"/private", map[string]any{"private": true}); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("the notebook's owner makes it private: %d", resp.StatusCode)
		}
		ben.note(ws, subnotebook, "Ben's note")
		_, losers := ana.doList("GET", at+"/private")
		worked := map[string]any{}
		for _, l := range losers {
			worked[l["userId"].(string)] = l["worked"]
		}
		if len(worked) != 2 || worked[ben.userID()] != true || worked[owner.userID()] != false {
			t.Fatalf("who would lose it: %v", losers)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		open := socket(t, ctx, s, owner)
		ok(ana, "PUT", at+"/private", map[string]any{"private": true, "keep": []string{ben.userID()}}, 204)
		// The devices of those it is hidden from are told to let go of it now.
		for said := (map[string]any{}); said["type"] != "reset"; {
			said = readSocket(t, ctx, open)
		}
		if got := roles(ben); got != "Ana owner, Ben editor, Cleo editor" {
			t.Fatalf("in the private subnotebook are %s", got)
		}
		ok(owner, "GET", at+"/people", nil, 404)
		if use := ok(owner, "GET", "/notebooks/"+ws+"/private-subnotebooks", nil, 200); use["subnotebooks"] != 1.0 {
			t.Fatalf("private subnotebooks = %v", use)
		}
		ok(ben, "GET", "/notebooks/"+ws+"/private-subnotebooks", nil, 403)

		// Before an account goes: what of theirs passes on.
		if gone := fmt.Sprint(ok(ana, "GET", "/me/deletion", nil, 200)["privateSubnotebooks"]); !strings.Contains(gone, "The Lighthouse") || !strings.Contains(gone, "passesOn:true") {
			t.Fatalf("deleting the account would take %s", gone)
		}
		for range 2 {
			ana.make(ws, "notes", map[string]any{"title": "Only mine"})
		}
		if n := ok(ana, "GET", "/me/deletion", nil, 200)["unfiled"]; n != 2.0 {
			t.Fatalf("deleting the account would take %v unfiled notes, want 2", n)
		}

		// Giving it away wants a sign-in of the last minutes.
		q := "UPDATE sessions SET created_at = ? WHERE user_id = ?"
		if d.Dialect == db.Postgres {
			q = "UPDATE sessions SET created_at = $1 WHERE user_id = $2"
		}
		signedIn := func(ago time.Duration) {
			t.Helper()
			if _, err := d.ExecContext(context.Background(), q, time.Now().Add(-ago).UTC(), ana.userID()); err != nil {
				t.Fatal(err)
			}
		}
		signedIn(11 * time.Minute)
		if got := ok(ana, "PUT", at+"/owner", map[string]string{"userId": ben.userID()}, 403); got["error"] != "sign_in_again" {
			t.Fatalf("handing over with an old sign-in = %v", got)
		}
		signedIn(0)
		ok(ana, "PUT", at+"/owner", map[string]string{"userId": cleo.userID()}, 400) // a guest owns nothing
		ok(ana, "PUT", at+"/owner", map[string]string{"userId": ben.userID()}, 204)
		if got := roles(ana); got != "Ana editor, Ben owner, Cleo editor" {
			t.Fatalf("after handing it over: %s", got)
		}
		_, events := ben.request("GET", at+"/activity", nil)
		for _, kind := range []string{"made_private", "handed_over"} {
			if !bytes.Contains(events, []byte(kind)) {
				t.Errorf("the subnotebook's history has no %s: %s", kind, events)
			}
		}
		ok(ana, "PUT", at+"/private", map[string]any{"private": false}, 403) // no longer Ana's

		// Leaving is anyone's own to do.
		ok(cleo, "DELETE", at+"/people/"+cleo.userID(), nil, 204)
		ok(cleo, "GET", at+"/people", nil, 404)
	})
}

// What an API token reaches, a private subnotebook is in only if its owner is.
func TestATokenSeesAPrivateSubnotebookAsItsOwnerDoes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		at := "/notebooks/" + b.ws + "/subnotebooks/" + b.subnotebook["subnotebook"]
		for who, want := range map[string]int{"notebook owner": 404, "member who edits": 200} {
			resp, made := b.people[who].do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "notebookId": b.ws})
			if resp.StatusCode != 201 {
				t.Fatalf("token = %d %v", resp.StatusCode, made)
			}
			req, _ := http.NewRequest("GET", b.s.URL+"/api/v1"+at, nil)
			req.Header.Set("Authorization", "Bearer "+made["secret"].(string))
			got, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = got.Body.Close()
			if got.StatusCode != want {
				t.Errorf("%s's token reads the subnotebook: %d, want %d", who, got.StatusCode, want)
			}
		}
	})
}

// A private subnotebook goes to its owner when the notebook is deleted, and what its
// text shows still opens from the address the text has it under: for them, not for a token of theirs that reaches only the notebook it left.
func TestAPictureOpensFromWhereItsNoteWas(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		at := "/notebooks/" + b.ws + "/file-versions/" + b.subnotebook["file_version"] + "/file"
		_, made := b.author.do("POST", "/me/tokens", map[string]any{"name": "Script", "notebookId": b.ws})
		withToken := func() int {
			t.Helper()
			req, _ := http.NewRequest("GET", b.s.URL+"/api/v1"+at, nil)
			req.Header.Set("Authorization", "Bearer "+made["secret"].(string))
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = resp.Body.Close()
			return resp.StatusCode
		}
		if got := withToken(); got != 200 {
			t.Fatalf("the token opens the file before: %d", got)
		}
		if resp, out := b.people["notebook owner"].do("DELETE", "/notebooks/"+b.ws, nil); resp.StatusCode != 204 {
			t.Fatalf("deleting the notebook = %d %v", resp.StatusCode, out)
		}
		if got := withToken(); got == 200 {
			t.Error("the token reaches the author's personal notebook")
		}
		if resp, body := b.author.request("GET", at, nil); resp.StatusCode != 200 || !bytes.Contains(body, []byte("Quillfish")) {
			t.Errorf("the author opens it = %d %s", resp.StatusCode, body)
		}
		for who, c := range b.people {
			if resp, _ := c.request("GET", at, nil); resp.StatusCode == 200 {
				t.Errorf("%s opens it", who)
			}
		}
	})
}

// The same of a note in someone's Unfiled there, which goes to their own notebook.
func TestWhatIsUnfiledOpensFromWhereItWas(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		if resp, out := b.people["notebook owner"].do("DELETE", "/notebooks/"+b.ws, nil); resp.StatusCode != 204 {
			t.Fatalf("deleting the notebook = %d %v", resp.StatusCode, out)
		}
		for _, x := range b.list[1:] {
			at := "/notebooks/" + b.ws + "/attachments/" + x.rows["note_attachment"] + "/file"
			if resp, body := b.author.request("GET", at, nil); resp.StatusCode != 200 {
				t.Errorf("the author opens a picture of %s = %d %s", x.name, resp.StatusCode, body)
			}
			for who, c := range b.people {
				if resp, _ := c.request("GET", at, nil); resp.StatusCode == 200 {
					t.Errorf("%s opens a picture of %s", who, x.name)
				}
			}
		}
	})
}

// A subnotebook goes to another notebook of its owner's, for them from the app alone.
func TestMovingASubnotebookOverHTTP(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecrets(t, d)
		_, made := b.author.do("POST", "/notebooks", map[string]string{"name": "Mine"})
		to := made["id"].(string)
		at := func(ws string) string { return "/notebooks/" + ws + "/subnotebooks/" + b.subnotebook["subnotebook"] }
		_, token := b.author.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "allNotebooks": true})
		if code, out := tokenCall(t, b.s, token["secret"].(string), "PUT", at(b.ws)+"/notebook", `{"notebookId":"`+to+`"}`, nil); code != 403 || out["error"] != "token_not_allowed" {
			t.Fatalf("a script moves it = %d %v", code, out)
		}
		for what, c := range map[string]struct {
			who  *client
			to   string
			want int
		}{
			"to where it is":        {b.author, b.ws, 400},
			"by an editor":          {b.people["editor"], to, 403},
			"by who can't see it":   {b.people["notebook owner"], to, 404},
			"to one they aren't in": {b.author, uuid.NewString(), 404},
		} {
			if resp, out := c.who.do("PUT", at(b.ws)+"/notebook", map[string]any{"notebookId": c.to}); resp.StatusCode != c.want {
				t.Errorf("%s = %d %v, want %d", what, resp.StatusCode, out, c.want)
			}
		}
		if resp, out := b.author.do("PUT", at(b.ws)+"/notebook", map[string]any{"notebookId": to, "private": false}); resp.StatusCode != 204 {
			t.Fatalf("move = %d %v", resp.StatusCode, out)
		}
		if resp, _ := b.author.do("GET", at(to), nil); resp.StatusCode != 200 {
			t.Errorf("it is not where it went: %d", resp.StatusCode)
		}
		for who, c := range b.people {
			for _, ws := range []string{b.ws, to} {
				if resp, _ := c.do("GET", at(ws), nil); resp.StatusCode != 404 {
					t.Errorf("%s still reads it: %d", who, resp.StatusCode)
				}
			}
		}
		// What its notes show opens from the address their text has.
		if resp, _ := b.author.request("GET", "/notebooks/"+b.ws+"/file-versions/"+b.subnotebook["file_version"]+"/file", nil); resp.StatusCode != 200 {
			t.Errorf("a file of it, at its old address = %d", resp.StatusCode)
		}
	})
}
