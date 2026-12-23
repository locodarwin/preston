package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/config"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// preston subnotebook list tells someone's subnotebooks apart without saying what a private
// one is called, and preston subnotebook hand-over gives one to someone else.
func TestSubnotebookCommands(t *testing.T) {
	flags := []string{"--data-dir", t.TempDir()}
	run := func(f func(args []string, out *bytes.Buffer) error, args ...string) (string, error) {
		var out bytes.Buffer
		err := f(append(args, flags...), &out)
		return out.String(), err
	}
	list := func(args []string, out *bytes.Buffer) error { return listSubnotebooks(args, out) }
	handOver := func(args []string, out *bytes.Buffer) error { return handOverSubnotebook(args, out) }

	if err := withAccounts("test", flags, func(ctx context.Context, acc *accounts.Service) error {
		link, err := acc.SetupLink(ctx)
		if err != nil {
			return err
		}
		u, _ := url.Parse(link)
		_, err = acc.CompleteSetup(ctx, u.Query().Get("token"), "Ana", "ana@example.com", accounts.Client{})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	lib, subnotebook := uuid.NewString(), uuid.NewString()
	var ben string
	if err := withStore("test", flags, func(ctx context.Context, _ config.Config, st *store.Store, log *slog.Logger) error {
		ana, err := st.GetUserByEmail(ctx, "ana@example.com")
		if err != nil {
			return err
		}
		now := store.Now()
		ben = uuid.NewString()
		if err := st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: ben, Email: "ben@example.com", Name: "Ben", Now: now}); err != nil {
			return err
		}
		if err := st.CreateNotebook(ctx, sqlitedb.CreateNotebookParams{ID: lib, Name: "Harbor Press", Slug: "harbor", Now: now}); err != nil {
			return err
		}
		for id, role := range map[string]string{ana.ID: "owner", ben: "member"} {
			if err := st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: lib, UserID: id, Role: role, Now: now}); err != nil {
				return err
			}
		}
		fields := map[string]json.RawMessage{"name": json.RawMessage(`"Quillfish"`), "sort_key": json.RawMessage(`"a0"`)}
		s := syncer.New(st, log, nil)
		res, _, err := s.Push(ctx, ana.ID, lib, []syncer.Op{{OpID: uuid.NewString(), Entity: "subnotebook", ID: subnotebook, HLC: "0000000000001-0001-test", Fields: fields}})
		if err != nil || res[0].Status != "applied" {
			t.Fatalf("push = %v %v", res, err)
		}
		return s.SetPrivate(ctx, ana.ID, lib, subnotebook, true, nil)
	}); err != nil {
		t.Fatal(err)
	}

	out, err := run(list, "ana@example.com")
	if err != nil || !strings.Contains(out, subnotebook) || !strings.Contains(out, "yes") || strings.Contains(out, "Quillfish") {
		t.Fatalf("list = %v\n%s", err, out)
	}
	if out, err := run(list, "ben@example.com"); err != nil || out != "Ben owns no subnotebooks.\n" {
		t.Fatalf("list of someone with none = %v %q", err, out)
	}
	if out, err := run(handOver, subnotebook, "Ben@example.com"); err != nil || !strings.HasPrefix(out, "Ben now owns the subnotebook "+subnotebook) {
		t.Fatalf("hand-over = %v %q", err, out)
	}
	if out, err := run(list, "ben@example.com"); err != nil || !strings.Contains(out, subnotebook) {
		t.Fatalf("list after it = %v\n%s", err, out)
	}
	// The running server is left to tell them.
	if err := withStore("test", flags, func(ctx context.Context, _ config.Config, st *store.Store, _ *slog.Logger) error {
		var n int
		err := st.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM jobs WHERE kind = 'notify.subnotebook'").Scan(&n)
		if n != 1 {
			t.Errorf("%d notices wait", n)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}

	for _, args := range [][]string{{subnotebook, "nobody@example.com"}, {uuid.NewString(), "ben@example.com"}, {subnotebook}, {}} {
		if _, err := run(handOver, args...); err == nil {
			t.Errorf("hand-over %v was done", args)
		}
	}
	if _, err := run(list, "nobody@example.com"); err == nil || !strings.Contains(err.Error(), "no user") {
		t.Errorf("list of nobody = %v", err)
	}
	if _, err := run(list); err == nil || !strings.Contains(err.Error(), "usage") {
		t.Errorf("list without an address = %v", err)
	}
}
