package main

import (
	"context"
	"log/slog"
	"strings"
	"time"
	"unicode"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/backup"
	"github.com/locodarwin/preston/server/internal/config"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/store"
)

// What the commands that read or change accounts share.

// withAccounts opens the database the settings name, migrated as the server
// would, and runs fn with the accounts service on it.
func withAccounts(name string, args []string, fn func(context.Context, *accounts.Service) error) error {
	return withStore(name, args, func(ctx context.Context, cfg config.Config, st *store.Store, log *slog.Logger) error {
		sender, err := mail.New(cfg.SMTPURL, cfg.MailFrom, log)
		if err != nil {
			return err
		}
		acc, err := newAccounts(cfg, st, sender, log)
		if err != nil {
			return err
		}
		return fn(ctx, acc)
	})
}

// withStore runs a command on the database the settings in args name, which
// the server may be using.
func withStore(name string, args []string, fn func(context.Context, config.Config, *store.Store, *slog.Logger) error) error {
	cfg, err := config.LoadFromOS(name, args)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute) // room for a backup before migrating
	defer cancel()
	d, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	log := newLogger(cfg)
	if _, err := backup.Prepare(ctx, d, cfg.BackupDir, log); err != nil {
		return err
	}
	return fn(ctx, cfg, store.New(d), log)
}

// printable is text from the database made safe for a terminal: people
// choose their own names and an organization its messages, and an escape in one
// would be the terminal's to obey (OSC 52 writes the clipboard). Control
// and format characters become spaces; the joiner emoji need stays.
func printable(s string) string {
	return strings.Map(func(r rune) rune {
		if r != '\u200D' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r)) {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(s, "\uFFFD"))
}

// errorLine is an error as main prints it: its words may be the server's,
// naming what someone else named, so they get printable's cleaning, but
// the error's own line ends and tabs (a usage line) stay.
func errorLine(err error) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if r != '\u200D' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r)) {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(err.Error(), "\uFFFD"))
}
