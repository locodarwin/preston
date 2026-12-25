package accounts_test

import (
	"context"
	"io"
	"log/slog"
	"net/url"
	"testing"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
)

// Where no email goes out, whoever invites someone gets the link to hand over. It makes
// an account for someone new, and joins nobody who has one without their signing in.
func TestAnInvitationIsHandedOverWhereNoEmailGoesOut(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
		none, err := mail.New("", "preston@example.org", quiet)
		if err != nil {
			t.Fatal(err)
		}
		st := store.New(d)
		svc, err := accounts.New(st, none, quiet, accounts.Config{
			BaseURL: "http://localhost:8080", Origin: "http://localhost:8080", RPID: "localhost",
			Secrets: keyfile.At(t.TempDir()),
		})
		if err != nil {
			t.Fatal(err)
		}
		f := &fixture{svc: svc, st: st, d: d}
		ada := f.setup(t).User
		tokenIn := func(link string) string {
			t.Helper()
			u, err := url.Parse(link)
			if err != nil || u.Path != "/invite" || u.Query().Get("token") == "" {
				t.Fatalf("link = %q, %v", link, err)
			}
			return u.Query().Get("token")
		}
		invited := func(name string) (string, string) {
			t.Helper()
			ws, err := svc.CreateNotebook(ctx, ada.ID, name)
			if err != nil {
				t.Fatal(err)
			}
			inv, err := svc.Invite(ctx, ada, ws.ID, "ben@example.com", authz.Member)
			if err != nil {
				t.Fatal(err)
			}
			return ws.ID, tokenIn(inv.Link)
		}

		_, token := invited("House")
		in, _, err := svc.AcceptInvite(ctx, token, nil, "Ben", accounts.Client{})
		if err != nil || in.SessionToken == "" {
			t.Fatalf("someone new = %+v, %v", in, err)
		}

		garden, token := invited("Garden")
		_, _, err = svc.AcceptInvite(ctx, token, nil, "", accounts.Client{})
		wantKind(t, err, accounts.Forbidden)
		if list, err := svc.Notebooks(ctx, in.User.ID); err != nil || len(list) != 2 {
			t.Errorf("Ben is in %d notebooks (%v), and never said yes to %s", len(list), err, garden)
		}
		// Nor once email goes out: this link still came by hand.
		mails, err := accounts.New(st, &outbox{}, quiet, accounts.Config{
			BaseURL: "http://localhost:8080", Origin: "http://localhost:8080", RPID: "localhost",
			Secrets: keyfile.At(t.TempDir()),
		})
		if err != nil || !mails.SendsEmail() {
			t.Fatalf("a server that sends email: %v", err)
		}
		_, _, err = mails.AcceptInvite(ctx, token, nil, "", accounts.Client{})
		wantKind(t, err, accounts.Forbidden)
		if _, _, err := svc.AcceptInvite(ctx, token, &in.User, "", accounts.Client{}); err != nil {
			t.Errorf("signed in, Ben joins: %v", err)
		}
	})
}

// Where email goes out, the link is for whoever has the address, and the inviter never sees it.
func TestAnEmailedInvitationIsNotShownToTheInviter(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		f := newFixture(t, d)
		ada := f.setup(t).User
		ws, err := f.svc.CreateNotebook(ctx, ada.ID, "House")
		if err != nil {
			t.Fatal(err)
		}
		inv, err := f.svc.Invite(ctx, ada, ws.ID, "ben@example.com", authz.Member)
		if err != nil || inv.Link != "" {
			t.Errorf("link = %q, %v", inv.Link, err)
		}
	})
}
