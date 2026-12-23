package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"text/tabwriter"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/config"
	"github.com/locodarwin/preston/server/internal/notify"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// What whoever runs the server can do about the subnotebooks of someone who can
// no longer be reached. A private one's name is not theirs to read, so it is
// not printed: its ID, its size and the notebook it is in tell it apart.

func userByEmail(ctx context.Context, st *store.Store, raw string) (store.User, error) {
	email, err := accounts.NormalizeEmail(raw)
	if err != nil {
		return store.User{}, err
	}
	u, err := st.GetUserByEmail(ctx, email)
	if errors.Is(err, sql.ErrNoRows) {
		return u, fmt.Errorf("no user has the address %s", email)
	}
	return u, err
}

// listSubnotebooks prints the subnotebooks someone owns, for handOverSubnotebook.
func listSubnotebooks(args []string, out io.Writer) error {
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return errors.New("usage: preston subnotebook list <email> [settings flags]")
	}
	return withStore("preston subnotebook list", args[1:], func(ctx context.Context, _ config.Config, st *store.Store, _ *slog.Logger) error {
		u, err := userByEmail(ctx, st, args[0])
		if err != nil {
			return err
		}
		subnotebooks, err := st.ListSubnotebooksForServer(ctx, sql.NullString{String: u.ID, Valid: true})
		if err != nil {
			return err
		}
		if len(subnotebooks) == 0 {
			_, err := fmt.Fprintf(out, "%s owns no subnotebooks.\n", printable(u.Name))
			return err
		}
		w := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
		_, _ = fmt.Fprintln(w, "ID\tNOTEBOOK\tPRIVATE\tMADE\tKB")
		for _, p := range subnotebooks {
			private := "no"
			if p.Private {
				private = "yes"
			}
			_, _ = fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%d\n", p.ID, printable(p.NotebookName), private, p.CreatedAt.Format("2006-01-02"), (p.Bytes+1023)/1024)
		}
		return w.Flush()
	})
}

// handOverSubnotebook makes someone else the owner of a subnotebook. It works with the
// server running, which tells whose it was and whose it is; the subnotebook's own
// history says it too.
func handOverSubnotebook(args []string, out io.Writer) error {
	if len(args) < 2 || strings.HasPrefix(args[0], "-") || strings.HasPrefix(args[1], "-") {
		return errors.New("usage: preston subnotebook hand-over <subnotebook-id> <email> [settings flags]")
	}
	return withStore("preston subnotebook hand-over", args[2:], func(ctx context.Context, _ config.Config, st *store.Store, log *slog.Logger) error {
		u, err := userByEmail(ctx, st, args[1])
		if err != nil {
			return err
		}
		sync := syncer.New(st, log, nil)
		sync.SetHandOverNotice(notify.SubnotebookHandedOver)
		if err := sync.HandOverAsServer(ctx, args[0], u.ID); err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "%s now owns the subnotebook %s. They and whoever owned it before are told.\n", printable(u.Name), args[0])
		return err
	})
}
