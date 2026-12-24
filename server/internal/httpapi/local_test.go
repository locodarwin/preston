package httpapi

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

const testLocalKey = "a-key-of-enough-length-0123456789abcdef"

func localServer(t *testing.T) *testServer {
	t.Helper()
	s := newServerLocal(t, dbtest.Open(t), testLocalKey, nil)
	if err := s.acc.EnsureLocalOwner(t.Context()); err != nil {
		t.Fatal(err)
	}
	return s
}

// signIn opens the app's first address, as its window does.
func signInLocal(t *testing.T, c *client, key string) int {
	t.Helper()
	resp, _ := c.do("GET", "/auth/local?key="+key, nil)
	return resp.StatusCode
}

func TestLocalModeSignsInOnceWithItsKey(t *testing.T) {
	s := localServer(t)
	window := s.browser(t)
	if resp, _ := window.do("GET", "/me", nil); resp.StatusCode != 401 {
		t.Fatalf("before = %d", resp.StatusCode)
	}
	if code := signInLocal(t, s.browser(t), "wrong"); code != 403 {
		t.Fatalf("a wrong key = %d", code)
	}
	signInLocal(t, window, testLocalKey)
	resp, me := window.do("GET", "/me", nil)
	if resp.StatusCode != 200 || me["name"] != "You" {
		t.Fatalf("after = %d %v", resp.StatusCode, me)
	}
	// Used once, it's gone: another program that read it later gets nothing.
	other := s.browser(t)
	if code := signInLocal(t, other, testLocalKey); code != 403 {
		t.Fatalf("again = %d", code)
	}
	if resp, _ := other.do("GET", "/me", nil); resp.StatusCode != 401 {
		t.Fatalf("the other program = %d", resp.StatusCode)
	}
	_, state := window.do("GET", "/auth/state", nil)
	if state["local"] != true || state["setupRequired"] != false {
		t.Fatalf("state = %v", state)
	}
}

func TestLocalModeProvesItKnowsTheKey(t *testing.T) {
	s := localServer(t)
	resp, err := http.Get(s.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if got := resp.Header.Get("X-Preston-Local-Proof"); got != challengeOf(testLocalKey) {
		t.Fatalf("proof = %q", got)
	}
	// Only there: nothing else needs it.
	resp, err = http.Get(s.URL + "/api/v1/auth/state")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if got := resp.Header.Get("X-Preston-Local-Proof"); got != "" {
		t.Fatalf("elsewhere = %q", got)
	}
}

func TestLocalModeAnswersOnlyToItsOwnAddress(t *testing.T) {
	s := localServer(t)
	for _, path := range []string{"/", "/api/v1/auth/state"} {
		req, err := http.NewRequest("GET", s.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Host = "evil.example"
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != 403 {
			t.Fatalf("%s under another name = %d", path, resp.StatusCode)
		}
	}
}

func TestLocalModeClosesWhatNeedsOtherPeople(t *testing.T) {
	s := localServer(t)
	window := s.browser(t)
	signInLocal(t, window, testLocalKey)
	_, list := window.doList("GET", "/notebooks")
	ws := "/notebooks/" + list[0]["id"].(string)
	for _, c := range [][2]string{
		{"POST", "/auth/magic-link"},
		{"POST", "/auth/app-code"},
		{"POST", "/auth/setup"},
		{"POST", "/auth/sign-out"},
		{"POST", "/auth/passkey/begin"},
		{"POST", "/auth/desktop/code"},
		{"POST", "/me/passkeys/begin"},
		{"GET", "/me/sessions"},
		{"POST", "/me/delete"},
		{"POST", ws + "/invites"},
		{"GET", "/invites/x"},
		{"DELETE", ws + "/members/x"},
		{"PATCH", ws + "/members/x"},
		{"GET", ws + "/subnotebooks/x/guests"},
		{"PUT", ws + "/subnotebooks/x/owner"},
		{"PUT", ws + "/subnotebooks/x/private"},
		{"POST", ws + "/subnotebooks/x/invites"},
		{"PUT", ws + "/subnotebooks/x/people/y"},
		{"GET", "/admin/status"},
	} {
		if resp, _ := window.do(c[0], c[1], map[string]string{}); resp.StatusCode != 403 {
			t.Errorf("%s %s = %d", c[0], c[1], resp.StatusCode)
		}
	}
	// The rest is Preston as usual, API tokens included, which elsewhere want a recent sign-in.
	window.subnotebook(list[0]["id"].(string), "Garden")
	if resp, _ := window.do("GET", ws+"/members", nil); resp.StatusCode != 200 {
		t.Fatalf("members = %d", resp.StatusCode)
	}
}

// Nothing leaves this computer in the desktop app's mode, a test email included.
func TestLocalModeSendsNoTestEmail(t *testing.T) {
	s := localServer(t)
	window := s.browser(t)
	signInLocal(t, window, testLocalKey)
	if resp, _ := window.do("POST", "/me/settings/notifications/test-email", nil); resp.StatusCode != 403 {
		t.Errorf("a test email = %d", resp.StatusCode)
	}
}

func TestElsewhereThereIsNoLocalSignIn(t *testing.T) {
	s := newServerOn(t, dbtest.Open(t))
	if code := signInLocal(t, s.browser(t), testLocalKey); code != 404 {
		t.Fatalf("= %d", code)
	}
}

// A script on this computer works in a notebook as on a server, with an API
// token. Nothing asks for a sign-in the window never had, and nothing is
// emailed, while the security log has it all.
func TestLocalModeOpensTokens(t *testing.T) {
	d := dbtest.Open(t)
	s := newServerLocal(t, d, testLocalKey, nil)
	if err := s.acc.EnsureLocalOwner(t.Context()); err != nil {
		t.Fatal(err)
	}
	window := s.browser(t)
	signInLocal(t, window, testLocalKey)

	// The window signed in long ago: here that is no reason to ask again.
	if _, err := d.ExecContext(t.Context(), "UPDATE sessions SET created_at = ?", time.Now().Add(-3*time.Hour).UTC()); err != nil {
		t.Fatal(err)
	}
	s.mail.mu.Lock()
	s.mail.last = ""
	s.mail.mu.Unlock()

	// Made, listed, used, grown and revoked.
	_, list := window.doList("GET", "/notebooks")
	ws := list[0]["id"].(string)
	resp, made := window.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "notebookIds": []string{ws}})
	if resp.StatusCode != 201 || !strings.HasPrefix(made["secret"].(string), accounts.TokenPrefix) {
		t.Fatalf("a token = %d %v", resp.StatusCode, made)
	}
	mine, secret := made["token"].(map[string]any)["id"].(string), made["secret"].(string)
	if resp, tokens := window.doList("GET", "/me/tokens"); resp.StatusCode != 200 || len(tokens) != 1 {
		t.Fatalf("tokens = %d %v", resp.StatusCode, tokens)
	}
	subnotebooks := "/notebooks/" + ws + "/subnotebooks"
	if code, out := tokenCall(t, s, secret, "POST", subnotebooks, `{"name":"Garden"}`, nil); code != 201 {
		t.Fatalf("the token = %d %v", code, out)
	}
	if resp, body := window.do("PATCH", "/me/tokens/"+mine, map[string]any{"allNotebooks": true}); resp.StatusCode != 200 {
		t.Fatalf("a token grown = %d %v", resp.StatusCode, body)
	}

	// Still only under its own name: another Host is refused, token or no token.
	req, _ := http.NewRequest("GET", s.URL+"/api/v1"+subnotebooks, nil)
	req.Host = "evil.example"
	req.Header.Set("Authorization", "Bearer "+secret)
	if resp, err := http.DefaultClient.Do(req); err != nil {
		t.Fatal(err)
	} else if _ = resp.Body.Close(); resp.StatusCode != 403 {
		t.Fatalf("under another name = %d", resp.StatusCode)
	}
	// A web page can't send the token through the person's browser: no answer
	// to a preflight lets it.
	req, _ = http.NewRequest("OPTIONS", s.URL+"/api/v1"+subnotebooks, nil)
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "authorization, content-type")
	if resp, err := http.DefaultClient.Do(req); err != nil {
		t.Fatal(err)
	} else if _ = resp.Body.Close(); resp.Header.Get("Access-Control-Allow-Origin") != "" || resp.Header.Get("Access-Control-Allow-Headers") != "" {
		t.Fatalf("a preflight = %d %v", resp.StatusCode, resp.Header)
	}

	if resp, _ := window.do("DELETE", "/me/tokens/"+mine, nil); resp.StatusCode != 204 {
		t.Fatalf("revoke = %d", resp.StatusCode)
	}
	if code, _ := tokenCall(t, s, secret, "GET", subnotebooks, "", nil); code != 401 {
		t.Fatalf("a revoked token = %d", code)
	}
	if got := s.mail.lastText(); got != "" {
		t.Fatalf("emailed on this computer: %q", got)
	}
	// The security log has what was done, in the person's own.
	_, page := window.do("GET", "/me/security-events?limit=50", nil)
	kinds := map[string]int{}
	for _, e := range page["events"].([]any) {
		kinds[e.(map[string]any)["kind"].(string)]++
	}
	for _, kind := range []string{accounts.EventTokenMade, accounts.EventTokenRevoked} {
		if kinds[kind] == 0 {
			t.Errorf("no %s in %v", kind, kinds)
		}
	}
}

// The window's way in counts as recent in the desktop app's mode alone: a server
// asks for a recent sign-in whatever a session says it came from.
func TestOnlyTheLocalWindowSkipsTheRecentSignIn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		q := "UPDATE sessions SET created_at = ?, method = 'local'"
		if d.Dialect == db.Postgres {
			q = "UPDATE sessions SET created_at = $1, method = 'local'"
		}
		if _, err := d.ExecContext(t.Context(), q, time.Now().Add(-time.Hour).UTC()); err != nil {
			t.Fatal(err)
		}
		if resp, body := owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "allNotebooks": true}); resp.StatusCode != 403 || body["error"] != "sign_in_again" {
			t.Fatalf("a token = %d %v", resp.StatusCode, body)
		}
	})
}

// localWithToken is a place on this computer, its window signed in, and a token
// of the person's that can write.
func localWithToken(t *testing.T) (*testServer, *db.DB, *client, string, string) {
	t.Helper()
	d := dbtest.Open(t)
	s := newServerLocal(t, d, testLocalKey, nil)
	if err := s.acc.EnsureLocalOwner(t.Context()); err != nil {
		t.Fatal(err)
	}
	window := s.browser(t)
	signInLocal(t, window, testLocalKey)
	_, list := window.doList("GET", "/notebooks")
	ws := list[0]["id"].(string)
	resp, made := window.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "allNotebooks": true})
	if resp.StatusCode != 201 {
		t.Fatalf("a token = %d %v", resp.StatusCode, made)
	}
	return s, d, window, ws, made["secret"].(string)
}

// Tokens are open here, but a token still manages no tokens.
func TestLocalModeTokensManageNoTokens(t *testing.T) {
	s, _, _, _, secret := localWithToken(t)
	for _, c := range [][2]string{{"GET", "/me/tokens"}, {"POST", "/me/tokens"}} {
		if code, body := tokenCall(t, s, secret, c[0], c[1], "{}", nil); code != 403 || body["error"] != "token_not_allowed" {
			t.Errorf("%s %s with a token = %d %v", c[0], c[1], code, body)
		}
	}
}

// Only the window's own way in counts as recent: a session that came another
// way, were there one, meets the usual check.
func TestLocalModeAsksAnyOtherSessionForARecentSignIn(t *testing.T) {
	_, d, window, _, _ := localWithToken(t)
	if _, err := d.ExecContext(t.Context(), "UPDATE sessions SET created_at = ?, method = 'magic_link'", time.Now().Add(-time.Hour).UTC()); err != nil {
		t.Fatal(err)
	}
	if resp, body := window.do("POST", "/me/tokens", map[string]any{"name": "Another", "canWrite": true, "allNotebooks": true}); resp.StatusCode != 403 || body["error"] != "sign_in_again" {
		t.Fatalf("a token = %d %v", resp.StatusCode, body)
	}
}

// On a server, making a token emails its owner.
func TestOnServersTokensStillEmail(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s := newServerOn(t, d)
		owner := s.browser(t)
		s.setup(t, owner)
		if resp, _ := owner.do("POST", "/me/tokens", map[string]any{"name": "Script", "canWrite": true, "allNotebooks": true}); resp.StatusCode != 201 {
			t.Fatalf("a token = %d", resp.StatusCode)
		}
		if got := s.mail.lastText(); !strings.Contains(got, `An API token named "Script" was just made for your account`) {
			t.Fatalf("the email = %q", got)
		}
	})
}
