package db

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"modernc.org/sqlite"
	sqlitelib "modernc.org/sqlite/lib"
)

// SQLite has one writer at a time, and a connection that finds the database
// taken sleeps, looks again and in the end gives up: there is no line, so
// under steady writing an unlucky one never gets its turn while hundreds
// pass it. Within this process the writers therefore wait in a line of
// Preston's own, first come, first served, and SQLite's own waiting
// (busy_timeout) is left for other processes: the commands, or a tool that
// has the file open.

// writeWait is the longest a write waits for its turn. Turns take
// milliseconds, so this is only reached when something is very wrong, such
// as a disk that no longer answers.
const writeWait = 30 * time.Second

// ErrBusy means a write never got its turn. Nothing was written, and it may
// be sent again.
var ErrBusy = errors.New("the database is busy: other writes took too long")

// Write waits for the turn to write to a SQLite database and returns the
// function that ends it, which must be called. Hold no turn while asking
// for another. Postgres has many writers, so there it is no wait at all.
func (d *DB) Write(ctx context.Context) (done func(), err error) {
	if d.turn == nil {
		return func() {}, nil
	}
	long := time.NewTimer(writeWait)
	defer long.Stop()
	select {
	case d.turn <- struct{}{}:
		return func() { <-d.turn }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-long.C:
		return nil, ErrBusy
	}
}

// ExecContext runs one statement by itself, in its turn. What only reads
// but runs long, such as VACUUM INTO, goes to the embedded sql.DB, so that
// nobody's writing waits for it.
func (d *DB) ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error) {
	done, err := d.Write(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	return d.DB.ExecContext(ctx, query, args...)
}

// QueryRowContext runs a query for one row; one that writes (RETURNING) in
// its turn. No turn within writeWait leaves it to SQLite's own waiting.
func (d *DB) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	if strings.Contains(query, "RETURNING") {
		if done, err := d.Write(ctx); err == nil {
			defer done()
		}
	}
	return d.DB.QueryRowContext(ctx, query, args...)
}

// IsBusy reports whether err means the database could not take a write just
// now, though it may in a moment. Nothing of it was written.
func IsBusy(err error) bool {
	return errors.Is(err, ErrBusy) || sqliteCode(err) == sqlitelib.SQLITE_BUSY || sqliteCode(err) == sqlitelib.SQLITE_LOCKED
}

// IsFull reports whether err means the disk the database is on has no room.
// Nothing of the write that met it was written.
func IsFull(err error) bool {
	var pgErr *pgconn.PgError
	return sqliteCode(err) == sqlitelib.SQLITE_FULL || errors.As(err, &pgErr) && pgErr.Code == "53100"
}

// sqliteCode is the plain code of a SQLite error, without what its extended
// code adds, and 0 for any other.
func sqliteCode(err error) int {
	var e *sqlite.Error
	if !errors.As(err, &e) {
		return 0
	}
	return e.Code() & 0xff
}
