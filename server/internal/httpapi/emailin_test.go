package httpapi

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/inbound"
)

func TestAnAddressToEmailNotesTo(t *testing.T) {
	d := dbtest.Open(t)
	s := newServerWith(t, d, func(deps *Deps) {
		svc := inbound.New(nil, slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, "preston+{token}@example.com")
		r, err := inbound.NewReader(svc, "file:///nowhere", time.Hour, false)
		if err != nil {
			t.Fatal(err)
		}
		deps.Mailbox, deps.MailboxAddress = r, "preston+{token}@example.com"
	})
	owner := s.browser(t)
	s.setup(t, owner)

	if resp, in := owner.do("GET", "/me/email-in", nil); resp.StatusCode != 200 || in["available"] != true || in["on"] != false || in["address"] != nil {
		t.Fatalf("at first %d %v", resp.StatusCode, in)
	}
	_, one := owner.do("POST", "/me/email-in", nil)
	_, two := owner.do("POST", "/me/email-in", nil)
	if one["on"] != true || one["address"] == nil || one["address"] == two["address"] {
		t.Fatalf("%v, then %v", one, two)
	}

	// Allowing someone more takes a recent sign-in, taking them off doesn't.
	friend := map[string][]string{"senders": {"Friend <friend@example.net>"}}
	if resp, in := owner.do("PUT", "/me/email-in", friend); resp.StatusCode != 200 || in["senders"].([]any)[0] != "friend@example.net" {
		t.Fatalf("%d %v", resp.StatusCode, in)
	}
	q := "UPDATE sessions SET created_at = ?"
	if d.Dialect == db.Postgres {
		q = "UPDATE sessions SET created_at = $1"
	}
	if _, err := d.ExecContext(context.Background(), q, time.Now().Add(-11*time.Minute).UTC()); err != nil {
		t.Fatal(err)
	}
	if resp, body := owner.do("PUT", "/me/email-in", map[string][]string{"senders": {"friend@example.net", "another@example.net"}}); resp.StatusCode != 403 || body["error"] != "sign_in_again" {
		t.Errorf("%d %v", resp.StatusCode, body)
	}
	if resp, in := owner.do("PUT", "/me/email-in", map[string][]string{"senders": {}}); resp.StatusCode != 200 || len(in["senders"].([]any)) != 0 {
		t.Errorf("%d %v", resp.StatusCode, in)
	}
	if resp, _ := owner.do("DELETE", "/me/email-in", nil); resp.StatusCode != 204 {
		t.Errorf("%d", resp.StatusCode)
	}
	if _, in := owner.do("GET", "/me/email-in", nil); in["on"] != false || in["address"] != nil {
		t.Errorf("%v", in)
	}
}

func TestNoMailboxNoAddress(t *testing.T) {
	s := newAuthServer(t)
	owner := s.browser(t)
	s.setup(t, owner)
	if _, in := owner.do("GET", "/me/email-in", nil); in["available"] != false {
		t.Errorf("%v", in)
	}
	if resp, _ := owner.do("POST", "/me/email-in", nil); resp.StatusCode < 400 {
		t.Errorf("%d", resp.StatusCode)
	}
	if resp, _ := s.browser(t).do("GET", "/me/email-in", nil); resp.StatusCode != 401 {
		t.Errorf("signed out: %d", resp.StatusCode)
	}
}
