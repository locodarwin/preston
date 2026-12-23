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

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A book of a member's, from inviting someone to it to giving it away.
func TestBooksOverHTTP(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, lib := owner.do("POST", "/libraries", map[string]string{"name": "Harbor Press"})
		ws := lib["id"].(string)
		ana := s.join(t, owner, ws, "ana@example.com", "Ana", "member")
		ben := s.join(t, owner, ws, "ben@example.com", "Ben", "member")
		book := ana.project(ws, "The Lighthouse")
		at := "/libraries/" + ws + "/projects/" + book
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

		// Someone new gets an email that names the book and not the library.
		inv := ok(ana, "POST", at+"/invites", map[string]string{"email": "cleo@example.com", "role": "commenter"}, 201)
		if text := s.mail.lastText(); !strings.Contains(text, "The Lighthouse") || strings.Contains(text, "Harbor Press") {
			t.Fatalf("the invitation says %s", text)
		}
		token := s.mail.token(t)
		preview := ok(owner, "POST", "/invites/preview", map[string]string{"token": token}, 200)
		if preview["libraryName"] != "" || preview["bookName"] != "The Lighthouse" || preview["bookRole"] != "commenter" {
			t.Fatalf("its preview is %v", preview)
		}
		if _, list := ana.doList("GET", at+"/invites"); len(list) != 1 || list[0]["id"] != inv["id"] {
			t.Fatalf("the book's invitations are %v", list)
		}
		if resp, _ := ben.do("GET", at+"/invites", nil); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("a co-author reads the invitations: %d", resp.StatusCode)
		}
		cleo := s.browser(t)
		if got := ok(cleo, "POST", "/invites/accept", map[string]string{"token": token, "name": "Cleo"}, 200); got["signedIn"] != true || got["projectId"] != book {
			t.Fatalf("accept = %v", got)
		}
		_, libs := cleo.doList("GET", "/libraries")
		if said := fmt.Sprint(libs); len(libs) != 2 || !strings.Contains(said, "Shared by Ana") || strings.Contains(strings.ToLower(said), "harbor") {
			t.Fatalf("a guest is shown %v", libs)
		}
		// Someone in the library already is only given the role.
		ok(ana, "POST", at+"/invites", map[string]string{"email": "cleo@example.com", "role": "editor"}, 204)
		if got := roles(ana); got != "Ana owner, Ben co_author, Cleo editor, Shawn owner" && got != "Ana owner, Ben co_author, Cleo editor, Shawn co_author" {
			t.Fatalf("in the book are %s", got)
		}

		// Private: the owner sees first who would lose it, and only the owner
		// may do it.
		if resp, _ := owner.do("PUT", at+"/private", map[string]any{"private": true}); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("the library's owner makes it private: %d", resp.StatusCode)
		}
		ben.section(ws, book, "Ben's scene")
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
		if got := roles(ben); got != "Ana owner, Ben co_author, Cleo editor" {
			t.Fatalf("in the private book are %s", got)
		}
		ok(owner, "GET", at+"/people", nil, 404)
		if use := ok(owner, "GET", "/libraries/"+ws+"/private-books", nil, 200); use["books"] != 1.0 {
			t.Fatalf("private books = %v", use)
		}
		ok(ben, "GET", "/libraries/"+ws+"/private-books", nil, 403)

		// Before an account goes: what of theirs passes on.
		if gone := fmt.Sprint(ok(ana, "GET", "/me/deletion", nil, 200)["privateBooks"]); !strings.Contains(gone, "The Lighthouse") || !strings.Contains(gone, "passesOn:true") {
			t.Fatalf("deleting the account would take %s", gone)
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
		if got := roles(ana); got != "Ana co_author, Ben owner, Cleo editor" {
			t.Fatalf("after handing it over: %s", got)
		}
		_, events := ben.request("GET", at+"/activity", nil)
		for _, kind := range []string{"made_private", "handed_over"} {
			if !bytes.Contains(events, []byte(kind)) {
				t.Errorf("the book's history has no %s: %s", kind, events)
			}
		}
		ok(ana, "PUT", at+"/private", map[string]any{"private": false}, 403) // no longer Ana's

		// Leaving is anyone's own to do.
		ok(cleo, "DELETE", at+"/people/"+cleo.userID(), nil, 204)
		ok(cleo, "GET", at+"/people", nil, 404)
	})
}

// What an API token reaches, a private book is in only if its owner is.
func TestATokenSeesAPrivateBookAsItsOwnerDoes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecretBook(t, d)
		at := "/libraries/" + b.ws + "/projects/" + b.rows["project"]
		for who, want := range map[string]int{"library owner": 404, "member who edits": 200} {
			resp, made := b.people[who].do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "libraryId": b.ws})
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
				t.Errorf("%s's token reads the book: %d, want %d", who, got.StatusCode, want)
			}
		}
	})
}

// A private book goes to its owner when the library is deleted, and what its
// text shows still opens from the address the text has it under: for
// them, not for a token of theirs that reaches only the library it left.
func TestAPictureOpensFromWhereItsBookWas(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		b := newSecretBook(t, d)
		at := "/libraries/" + b.ws + "/file-versions/" + b.rows["file_version"] + "/file"
		_, made := b.author.do("POST", "/me/tokens", map[string]any{"name": "Script", "libraryId": b.ws})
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
		if resp, out := b.people["library owner"].do("DELETE", "/libraries/"+b.ws, nil); resp.StatusCode != 204 {
			t.Fatalf("deleting the library = %d %v", resp.StatusCode, out)
		}
		if got := withToken(); got == 200 {
			t.Error("the token reaches the author's personal library")
		}
		if resp, body := b.author.request("GET", at, nil); resp.StatusCode != 200 || !bytes.Contains(body, []byte("Vellumcrab")) {
			t.Errorf("the author opens it = %d %s", resp.StatusCode, body)
		}
		for who, c := range b.people {
			if resp, _ := c.request("GET", at, nil); resp.StatusCode == 200 {
				t.Errorf("%s opens it", who)
			}
		}
	})
}
