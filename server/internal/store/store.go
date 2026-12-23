// Package store is the one door to the database. Queries live in
// queries/queries.sql; sqlc generates them once per dialect (sqlitedb,
// pgdb), and gen writes the adapter that presents Postgres through the
// sqlitedb types, so callers see a single Queries interface.
package store

//go:generate go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate -f ../../sqlc.yaml
//go:generate go run ./gen

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store/pgdb"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// Queries is every query the server can make.
type Queries = sqlitedb.Querier

// Row and parameter types, named once for callers.
type (
	User     = sqlitedb.User
	Passkey  = sqlitedb.Passkey
	Session  = sqlitedb.Session
	Notebook = sqlitedb.Notebook
	Invite   = sqlitedb.Invite
)

// SyncEpochKey is the instance setting holding the sync epoch: a value
// that changes whenever the database goes back in time (a restore), so
// every device starts again from a fresh copy rather than trusting change
// numbers the restored database may hand out a second time.
const SyncEpochKey = "sync_epoch"

// restoresKey is the instance setting holding the times the database went back
// to an earlier state (Restored, as JSON), oldest first.
const restoresKey = "restores"

// keepRestores is how many of them are kept: a device that has been away for
// more takes what it has for lost to one of them.
const keepRestores = 20

// Restored is one time the database went back: it was restored from a backup, or
// its file put back by hand.
type Restored struct {
	At time.Time `json:"at"`
	// From is a time by which what is in it had been written: when the backup
	// was made, or else that of its last change. Zero when neither is known.
	From time.Time `json:"from"`
	// Was is the sync epoch the database had, and Epoch the one it was given.
	Was   string `json:"was"`
	Epoch string `json:"epoch"`
	// Seqs is what each notebook was up to: its change number, by notebook ID.
	Seqs map[string]int64 `json:"seqs"`
}

// Restores lists them.
func (s *Store) Restores(ctx context.Context) ([]Restored, error) {
	v, ok, err := s.InstanceSetting(ctx, restoresKey)
	if err != nil || !ok {
		return nil, err
	}
	var out []Restored
	return out, json.Unmarshal([]byte(v), &out)
}

// NoteRestore gives a database that went back to an earlier state a new sync
// epoch, and notes what it holds, so that devices can tell what was lost with
// this from what was deleted before. made is when the backup was, or zero.
func (s *Store) NoteRestore(ctx context.Context, made time.Time) error {
	r := Restored{At: Now(), From: made, Epoch: uuid.Must(uuid.NewV7()).String(), Seqs: map[string]int64{}}
	var err error
	if r.Was, _, err = s.InstanceSetting(ctx, SyncEpochKey); err != nil {
		return err
	}
	all, err := s.Restores(ctx)
	if err != nil {
		return err
	}
	rows, err := s.db.QueryContext(ctx, "SELECT id, change_seq FROM notebooks")
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		var seq int64
		if err := rows.Scan(&id, &seq); err != nil {
			return err
		}
		r.Seqs[id] = seq
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if made.IsZero() {
		err := s.db.QueryRowContext(ctx, "SELECT created_at FROM change_log ORDER BY created_at DESC LIMIT 1").Scan(&r.From)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	all = append(all, r)
	v, err := json.Marshal(all[max(0, len(all)-keepRestores):])
	if err != nil {
		return err
	}
	return s.InTx(ctx, func(q Queries) error {
		for key, value := range map[string]string{restoresKey: string(v), SyncEpochKey: r.Epoch} {
			if err := q.UpsertInstanceSetting(ctx, sqlitedb.UpsertInstanceSettingParams{Key: key, Value: value, UpdatedAt: r.At}); err != nil {
				return err
			}
		}
		return nil
	})
}

// PrivatePrefix begins the scope, in the change log's subnotebook_id, of a row
// one person alone sees, whatever anyone else's role. No ID holds a colon,
// so none is mistaken for one.
const PrivatePrefix = "user:"

// PrivateScope is the scope of what a user alone sees.
func PrivateScope(userID string) string { return PrivatePrefix + userID }

// ErrNotFound is returned in place of sql.ErrNoRows.
var ErrNotFound = sql.ErrNoRows

// Now is the current time as the database should store it: UTC, at the
// microsecond precision Postgres keeps, so values round-trip exactly.
func Now() time.Time { return time.Now().UTC().Truncate(time.Microsecond) }

// NullNow is Now for parameters that set a nullable time column.
func NullNow() sql.NullTime { return sql.NullTime{Time: Now(), Valid: true} }

// Store runs queries against the database, alone or in a transaction.
type Store struct {
	Queries
	db *db.DB
}

// New returns the Store for d's dialect.
func New(d *db.DB) *Store {
	return &Store{Queries: queriesFor(d.Dialect, d), db: d}
}

func queriesFor(dialect db.Dialect, conn sqlitedb.DBTX) Queries {
	if dialect == db.Postgres {
		return pgQueries{pgdb.New(conn)}
	}
	return sqlitedb.New(conn)
}

// txTries is how many times a transaction is run before an error that lets
// another through stands, and txWait the longest wait before the second
// try; each later one waits up to that much longer.
const (
	txTries = 6
	txWait  = 20 * time.Millisecond
)

// InTx runs fn in a transaction, committing if it returns nil.
//
// Postgres may end a transaction to break a deadlock with another: one
// person renames a note while someone types in another that links to it.
// It is then run again, a few times at most, so fn must begin by resetting
// whatever it changes outside the transaction.
func (s *Store) InTx(ctx context.Context, fn func(q Queries) error) error {
	return s.InTxConn(ctx, func(q Queries, _ *sql.Tx) error { return fn(q) })
}

// InTxConn is InTx for callers that also run their own SQL in the
// transaction, such as the sync package's field-by-field row writes.
func (s *Store) InTxConn(ctx context.Context, fn func(q Queries, tx *sql.Tx) error) error {
	for try := 1; ; try++ {
		err := s.tryTx(ctx, fn)
		if err == nil || try == txTries || !db.IsRetryable(err) {
			return err
		}
		// A random wait, so that two that met don't meet again.
		select {
		case <-ctx.Done():
			return err
		case <-time.After(rand.N(time.Duration(try) * txWait)):
		}
	}
}

func (s *Store) tryTx(ctx context.Context, fn func(q Queries, tx *sql.Tx) error) error {
	done, err := s.db.Write(ctx)
	if err != nil {
		return err
	}
	defer done()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := fn(queriesFor(s.db.Dialect, tx), tx); err != nil {
		if rbErr := tx.Rollback(); rbErr != nil {
			return fmt.Errorf("%w (rollback: %v)", err, rbErr)
		}
		return err
	}
	return tx.Commit()
}

// DB returns the underlying database, for read-only SQL of its own.
func (s *Store) DB() *db.DB { return s.db }

// InstanceSetting returns a setting's value, and false if it is unset.
func (s *Store) InstanceSetting(ctx context.Context, key string) (string, bool, error) {
	v, err := s.GetInstanceSetting(ctx, key)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return v, err == nil, err
}

// SetInstanceSetting creates or replaces a setting.
func (s *Store) SetInstanceSetting(ctx context.Context, key, value string) error {
	return s.UpsertInstanceSetting(ctx, sqlitedb.UpsertInstanceSettingParams{Key: key, Value: value, UpdatedAt: Now()})
}

// InitInstanceSetting stores value only if the key is unset, and returns
// whichever value is stored afterward. Safe against concurrent callers.
func (s *Store) InitInstanceSetting(ctx context.Context, key, value string) (string, error) {
	err := s.InsertInstanceSettingIfAbsent(ctx, sqlitedb.InsertInstanceSettingIfAbsentParams{Key: key, Value: value, UpdatedAt: Now()})
	if err != nil {
		return "", err
	}
	return s.GetInstanceSetting(ctx, key)
}

// ResetMember makes a member's devices load a notebook afresh, after
// their access to its subnotebooks changed: what they pulled before may hold
// rows they no longer see, and rows they now see were never sent. It
// raises the notebook's change number and records it for the member, so
// a pull from before it answers 410 and the device bootstraps again, even
// one that was offline when it happened. Run it in the transaction that
// changes the access.
func ResetMember(ctx context.Context, q Queries, notebookID, userID string) error {
	seq, err := q.BumpChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	return q.SetMemberResetSeq(ctx, sqlitedb.SetMemberResetSeqParams{NotebookID: notebookID, UserID: userID, ResetSeq: seq})
}
