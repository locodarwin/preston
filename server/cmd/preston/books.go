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

// What whoever runs the server can do about the books of someone who can no
// longer be reached. A private book's title is not theirs to read, so it is
// not printed: its ID, its size and the library it is in tell it apart.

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

// listBooks prints the books someone owns, for handOverBook.
func listBooks(args []string, out io.Writer) error {
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return errors.New("usage: preston book list <email> [settings flags]")
	}
	return withStore("preston book list", args[1:], func(ctx context.Context, _ config.Config, st *store.Store, _ *slog.Logger) error {
		u, err := userByEmail(ctx, st, args[0])
		if err != nil {
			return err
		}
		books, err := st.ListBooksForServer(ctx, sql.NullString{String: u.ID, Valid: true})
		if err != nil {
			return err
		}
		if len(books) == 0 {
			_, err := fmt.Fprintf(out, "%s owns no books.\n", printable(u.Name))
			return err
		}
		w := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
		_, _ = fmt.Fprintln(w, "ID\tLIBRARY\tPRIVATE\tMADE\tKB")
		for _, b := range books {
			private := "no"
			if b.Private {
				private = "yes"
			}
			_, _ = fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%d\n", b.ID, printable(b.LibraryName), private, b.CreatedAt.Format("2006-01-02"), (b.Bytes+1023)/1024)
		}
		return w.Flush()
	})
}

// handOverBook makes someone else the owner of a book. It works with the
// server running, which tells whose it was and whose it is; the book's own
// history says it too.
func handOverBook(args []string, out io.Writer) error {
	if len(args) < 2 || strings.HasPrefix(args[0], "-") || strings.HasPrefix(args[1], "-") {
		return errors.New("usage: preston book hand-over <book-id> <email> [settings flags]")
	}
	return withStore("preston book hand-over", args[2:], func(ctx context.Context, _ config.Config, st *store.Store, log *slog.Logger) error {
		u, err := userByEmail(ctx, st, args[1])
		if err != nil {
			return err
		}
		sync := syncer.New(st, log, nil)
		sync.SetHandOverNotice(notify.BookHandedOver)
		if err := sync.HandOverAsServer(ctx, args[0], u.ID); err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "%s now owns the book %s. They and whoever owned it before are told.\n", printable(u.Name), args[0])
		return err
	})
}
