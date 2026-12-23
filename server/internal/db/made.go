package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
)

// ErrNotOurs means the database says it is at a version this Preston knows,
// and does not hold what that version makes: a build from before the first
// migration was settled made it. Those numbered their databases 1 too, so
// the number alone would let the server start and then fail at every other
// request.
var ErrNotOurs = errors.New("this database was made by an early test build of Preston, and this Preston can't use it. " +
	"Nothing in it was changed. To start afresh, give Preston a new data folder. " +
	"To keep the books in this one, open it with the build that made it, export them there, and import them here")

// CheckMade refuses, with ErrNotOurs, a database whose tables are not those
// this binary's migrations make up to the version it is at. It only reads.
// Tables that Preston doesn't know are left out of it: a Postgres database
// may hold those of an extension.
func (d *DB) CheckMade(ctx context.Context) error {
	current, latest, err := d.SchemaVersion(ctx)
	if err != nil {
		return err
	}
	if current == 0 {
		return nil // new, with nothing in it
	}
	if current > latest {
		return newer(current, latest)
	}
	want, err := d.madeAt(ctx, current)
	if err != nil {
		return fmt.Errorf("what the database should hold: %w", err)
	}
	have, err := d.tables(ctx, d.DB)
	if err != nil {
		return err
	}
	for _, t := range want {
		i := slices.IndexFunc(have, func(h table) bool { return h.name == t.name })
		switch {
		case i < 0:
			return fmt.Errorf("%w (it has no table %s)", ErrNotOurs, t.name)
		case !sameColumns(t, have[i]):
			return fmt.Errorf("%w (its table %s is another)", ErrNotOurs, t.name)
		}
	}
	return nil
}

// madeAt is the tables this binary's migrations make up to a version, read
// from an empty database in memory. The two dialects' migrations make the
// same tables, so SQLite's answer does for Postgres too.
func (d *DB) madeAt(ctx context.Context, version int64) ([]table, error) {
	mem, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return nil, err
	}
	// Each connection to :memory: is a database of its own.
	mem.SetMaxOpenConns(1)
	made := &DB{DB: mem, Dialect: SQLite, turn: make(chan struct{}, 1), extra: d.extra}
	defer func() { _ = made.Close() }()
	if _, err := made.MigrateTo(ctx, version); err != nil {
		return nil, err
	}
	return made.tables(ctx, made.DB)
}
