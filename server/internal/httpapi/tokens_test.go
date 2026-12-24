package httpapi

import (
	"database/sql"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// asToken sends a request as a script would: the token, and no cookie or Origin.
func asToken(t *testing.T, s *testServer, secret, method, path string, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, s.URL+"/api/v1"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var text strings.Builder
	buf := make([]byte, 4096)
	for {
		n, err := resp.Body.Read(buf)
		text.Write(buf[:n])
		if err != nil {
			break
		}
	}
	return resp.StatusCode, text.String()
}

func TestAPITokens(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, ws := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		_, other := owner.do("POST", "/notebooks", map[string]string{"name": "Other"})
		wsID, otherID := ws["id"].(string), other["id"].(string)
		subnotebooks := "/notebooks/" + wsID + "/subnotebooks"

		make := func(body map[string]any) string {
			t.Helper()
			resp, made := owner.do("POST", "/me/tokens", body)
			if resp.StatusCode != 201 {
				t.Fatalf("make = %d %v", resp.StatusCode, made)
			}
			secret := made["secret"].(string)
			if !strings.HasPrefix(secret, "preston_") || len(secret) < 40 {
				t.Fatalf("secret = %q", secret)
			}
			return secret
		}
		reader := make(map[string]any{"name": "Reader", "canWrite": false, "allNotebooks": true})
		changer := make(map[string]any{"name": "Zapier", "canWrite": true, "notebookId": wsID, "expiresInDays": 90})

		// The list never holds the secret.
		resp, list := owner.doList("GET", "/me/tokens")
		if resp.StatusCode != 200 || len(list) != 2 || list[0]["name"] != "Zapier" || list[0]["secret"] != nil || list[0]["expiresAt"] == nil {
			t.Fatalf("list = %v", list)
		}
		// Nor the database: only its fingerprint.
		var kept string
		query := "SELECT token_hash FROM api_tokens WHERE name = 'Reader'"
		if err := d.QueryRowContext(t.Context(), query).Scan(&kept); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(kept, reader) || kept == reader {
			t.Fatal("the token itself is stored")
		}

		// In the security log.
		_, page := owner.do("GET", "/me/security-events", nil)
		if !strings.Contains(fmt.Sprint(page), "token_made") {
			t.Fatalf("not in the security log: %v", page)
		}

		// Reads and writes, as far as it may.
		if code, body := asToken(t, s, reader, "GET", subnotebooks, ""); code != 200 {
			t.Fatalf("read = %d %s", code, body)
		}
		if code, body := asToken(t, s, reader, "POST", subnotebooks, `{"name":"No"}`); code != 403 || !strings.Contains(body, "read only") {
			t.Fatalf("write with read only = %d %s", code, body)
		}
		code, body := asToken(t, s, changer, "POST", subnotebooks, `{"name":"From a script"}`)
		if code != 201 {
			t.Fatalf("write = %d %s", code, body)
		}

		// One notebook means that one.
		if code, _ := asToken(t, s, changer, "GET", "/notebooks/"+otherID+"/subnotebooks", ""); code != 403 {
			t.Fatalf("other notebook = %d", code)
		}
		if code, body := asToken(t, s, changer, "GET", "/notebooks", ""); code != 200 || strings.Contains(body, otherID) || !strings.Contains(body, wsID) {
			t.Fatalf("notebooks = %d %s", code, body)
		}
		if code, body := asToken(t, s, reader, "GET", "/notebooks", ""); code != 200 || !strings.Contains(body, otherID) {
			t.Fatalf("every notebook = %d %s", code, body)
		}

		// What needs the person, even with the strongest token.
		strong := make(map[string]any{"name": "Strong", "canWrite": true, "allNotebooks": true})
		for _, c := range []struct{ method, path string }{
			{"GET", "/me/tokens"}, {"POST", "/me/tokens"}, {"DELETE", "/me/tokens/" + uuid.NewString()},
			{"GET", "/me/sessions"}, {"GET", "/me/passkeys"}, {"POST", "/me/delete"}, {"POST", "/me/email"},
			{"GET", "/me/security-events"}, {"PATCH", "/me/settings/preferences"}, {"POST", "/auth/sign-out"},
			{"GET", "/admin/users"}, {"GET", "/admin/status"}, {"POST", "/admin/backups"},
			{"GET", "/notebooks/" + wsID + "/sync/bootstrap?" + syncQ}, {"POST", "/notebooks/" + wsID + "/sync/push"},
			{"POST", "/notebooks/" + wsID + "/sync/held"},
			{"POST", "/notebooks/" + wsID + "/invites"}, {"PATCH", "/notebooks/" + wsID + "/members/" + owner.userID()},
			{"DELETE", "/notebooks/" + wsID}, {"PATCH", "/notebooks/" + wsID},
			{"POST", "/notebooks"},
			{"GET", "/notebooks/" + wsID + "/subnotebooks/" + uuid.NewString() + "/guests"},
			{"PUT", "/notebooks/" + wsID + "/subnotebooks/" + uuid.NewString() + "/guests/" + owner.userID()},
			{"DELETE", "/notebooks/" + wsID + "/subnotebooks/" + uuid.NewString() + "/guests/" + owner.userID()},
			{"GET", "/notebooks/" + wsID + "/notes/" + uuid.NewString() + "/anything"},
			{"GET", "/notebooks/" + wsID + "/notes/" + uuid.NewString() + "/versions/more"},
		} {
			if code, body := asToken(t, s, strong, c.method, c.path, ""); code != 403 || !strings.Contains(body, "token_not_allowed") {
				t.Errorf("%s %s = %d %s", c.method, c.path, code, body)
			}
		}
		// A token that is no good says so, with no fallback to anything else.
		for _, bad := range []string{"preston_nonsense", "nonsense", ""} {
			req, _ := http.NewRequest("GET", s.URL+"/api/v1"+subnotebooks, nil)
			req.Header.Set("Authorization", "Bearer "+bad)
			r, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = r.Body.Close()
			if r.StatusCode != 401 {
				t.Errorf("%q = %d", bad, r.StatusCode)
			}
		}

		// Expired.
		expiring := make(map[string]any{"name": "Short", "canWrite": false, "allNotebooks": true, "expiresInDays": 1})
		past := time.Now().UTC().Add(-time.Hour)
		update := "UPDATE api_tokens SET expires_at = ? WHERE name = 'Short'"
		if d.Dialect == db.Postgres {
			update = "UPDATE api_tokens SET expires_at = $1 WHERE name = 'Short'"
		}
		if _, err := d.ExecContext(t.Context(), update, sql.NullTime{Time: past, Valid: true}); err != nil {
			t.Fatal(err)
		}
		if code, _ := asToken(t, s, expiring, "GET", subnotebooks, ""); code != 401 {
			t.Errorf("expired = %d", code)
		}

		// Revoked, at once.
		_, list = owner.doList("GET", "/me/tokens")
		var readerID string
		for _, l := range list {
			if l["name"] == "Reader" {
				readerID = l["id"].(string)
				if l["lastUsedAt"] == nil {
					t.Errorf("last used not noted: %v", l)
				}
			}
		}
		if resp, _ := owner.do("DELETE", "/me/tokens/"+readerID, nil); resp.StatusCode != 204 {
			t.Fatalf("revoke = %d", resp.StatusCode)
		}
		if code, _ := asToken(t, s, reader, "GET", subnotebooks, ""); code != 401 {
			t.Errorf("revoked = %d", code)
		}
		if resp, _ := s.browser(t).do("GET", "/me/tokens", nil); resp.StatusCode != 401 {
			t.Errorf("signed out list = %d", resp.StatusCode)
		}
	})
}

func TestATokenHasOnlyItsOwnersRights(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, ws := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		wsID := ws["id"].(string)
		member := s.join(t, owner, wsID, "dana@example.com", "Dana", "member")
		_, made := member.do("POST", "/me/tokens", map[string]any{"name": "Dana's", "canWrite": true, "allNotebooks": true})
		secret := made["secret"].(string)
		_, scoped := member.do("POST", "/me/tokens", map[string]any{"name": "Dana's team", "canWrite": true, "notebookId": wsID})
		subnotebooks := "/notebooks/" + wsID + "/subnotebooks"

		// A change is the person's.
		code, body := asToken(t, s, secret, "POST", "/notebooks/"+wsID+"/notes", `{"title":"Scripted","body":"By hand.","subnotebook_id":"`+member.subnotebook(wsID, "Garden")+`"}`)
		if code != 201 {
			t.Fatalf("write = %d %s", code, body)
		}
		id := body[strings.Index(body, `"id":"`)+6:]
		id = id[:strings.Index(id, `"`)]
		_, events := owner.doList("GET", "/notebooks/"+wsID+"/notes/"+id+"/versions")
		if len(events) == 0 || events[0]["actorName"] != "Dana" {
			t.Fatalf("versions = %v", events)
		}

		// Nothing another notebook of someone else's.
		_, private := owner.do("POST", "/notebooks", map[string]string{"name": "Mine alone"})
		if code, _ := asToken(t, s, secret, "GET", "/notebooks/"+private["id"].(string)+"/subnotebooks", ""); code != 404 && code != 403 {
			t.Fatalf("not theirs = %d", code)
		}
		// A notebook someone can't reach can't have a token.
		if resp, _ := member.do("POST", "/me/tokens", map[string]any{"name": "No", "canWrite": false, "notebookId": private["id"]}); resp.StatusCode != 404 {
			t.Fatalf("token for not theirs = %d", resp.StatusCode)
		}

		// Removed from the notebook, they are cut off at once, for good for one
		// made for it alone.
		if resp, _ := owner.do("DELETE", "/notebooks/"+wsID+"/members/"+member.userID(), nil); resp.StatusCode >= 300 {
			t.Fatalf("remove = %d", resp.StatusCode)
		}
		if code, _ := asToken(t, s, secret, "GET", subnotebooks, ""); code != 404 && code != 403 {
			t.Fatalf("removed = %d", code)
		}
		if code, _ := asToken(t, s, scoped["secret"].(string), "GET", subnotebooks, ""); code != 401 {
			t.Fatalf("one for that notebook = %d", code)
		}

		// An admin signing them out everywhere ends the rest.
		if resp, _ := owner.do("POST", "/admin/users/"+member.userID()+"/sign-out", nil); resp.StatusCode >= 300 {
			t.Fatalf("sign out = %d", resp.StatusCode)
		}
		if code, _ := asToken(t, s, secret, "GET", "/me", ""); code != 401 {
			t.Fatalf("after sign out = %d", code)
		}
	})
}

func TestAHiddenGuestsTokenStaysHidden(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		_, ws := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
		wsID := ws["id"].(string)
		root := "/notebooks/" + wsID
		pid := owner.subnotebook(wsID, "Shared")
		note := root + "/notes/" + owner.note(wsID, pid, "Shared note")

		ann := s.join(t, owner, wsID, "ann@example.com", "Ann", "guest")
		ben := s.join(t, owner, wsID, "ben@example.com", "Ben", "guest")
		share := root + "/subnotebooks/" + pid + "/guests/"
		if resp, _ := owner.do("PUT", share+ann.userID(), nil); resp.StatusCode >= 300 {
			t.Fatalf("share = %d", resp.StatusCode)
		}
		_, made := ann.do("POST", "/me/tokens", map[string]any{"name": "Ann's secret subnotebook", "canWrite": true, "allNotebooks": true})
		if code, body := asToken(t, s, made["secret"].(string), "PATCH", note, `{"title":"Changed","body":"By a script."}`); code != 200 {
			t.Fatalf("write = %d %s", code, body)
		}
		// Ann loses the subnotebook, and Ben, who shares nothing with her, gets it.
		owner.do("DELETE", share+ann.userID(), nil)
		owner.do("PUT", share+ben.userID(), nil)
		_, events := ben.doList("GET", note+"/versions")
		if len(events) == 0 || strings.Contains(fmt.Sprint(events), "Ann") {
			t.Fatalf("a hidden guest shows: %v", events)
		}
		_, seen := owner.doList("GET", note+"/versions")
		if !strings.Contains(fmt.Sprint(seen), "Ann") {
			t.Fatalf("a member should see it: %v", seen)
		}
	})
}
