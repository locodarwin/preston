package db_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// Writers take turns in the order they came, so that none waits for as long
// as others keep coming.
func TestWritersTakeTurnsInOrder(t *testing.T) {
	ctx := context.Background()
	d := dbtest.Open(t)
	done, err := d.Write(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var order, want []int
	var wg sync.WaitGroup
	for i := range 20 {
		want = append(want, i)
		wg.Go(func() {
			end, err := d.Write(ctx)
			if err != nil {
				t.Error(err)
				return
			}
			defer end()
			mu.Lock()
			defer mu.Unlock()
			order = append(order, i)
		})
		time.Sleep(5 * time.Millisecond) // it is in line before the next comes
	}
	done()
	wg.Wait()
	if !slices.Equal(order, want) {
		t.Errorf("they came in as %v", order)
	}
}

// Single statements wait for their turn too, the ones that answer with a row
// among them, and give up with their request. Reading waits for nobody, and
// neither does what goes to the database itself, as a backup does.
func TestOnlyWritesWaitForATurn(t *testing.T) {
	ctx := context.Background()
	d := dbtest.Open(t)
	if _, err := d.ExecContext(ctx, "CREATE TABLE turns (n INTEGER)"); err != nil {
		t.Fatal(err)
	}
	done, err := d.Write(ctx)
	if err != nil {
		t.Fatal(err)
	}
	short, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := d.ExecContext(short, "INSERT INTO turns VALUES (1)"); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("a write out of turn: %v", err)
	}
	var n int
	if err := d.QueryRowContext(ctx, "SELECT COUNT(*) FROM turns").Scan(&n); err != nil || n != 0 {
		t.Errorf("reading meanwhile: %d, %v", n, err)
	}
	if _, err := d.DB.ExecContext(ctx, "VACUUM INTO ?", filepath.Join(t.TempDir(), "copy.db")); err != nil {
		t.Errorf("a backup meanwhile: %v", err)
	}
	answered := make(chan error, 1)
	go func() {
		answered <- d.QueryRowContext(ctx, "INSERT INTO turns VALUES (2) RETURNING n").Scan(&n)
	}()
	select {
	case err := <-answered:
		t.Errorf("a write that answers with a row did not wait: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	done()
	if err := <-answered; err != nil || n != 2 {
		t.Errorf("once it was its turn: %d, %v", n, err)
	}
}

// A database another program holds is busy, not broken.
func TestAnotherProgramsLockIsBusy(t *testing.T) {
	ctx := context.Background()
	url := "sqlite://" + filepath.Join(t.TempDir(), "preston.db")
	mine, err := db.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = mine.Close() }()
	theirs, err := db.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = theirs.Close() }()
	tx, err := theirs.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := mine.ExecContext(ctx, "CREATE TABLE turns (n INTEGER)"); !db.IsBusy(err) || db.IsFull(err) {
		t.Errorf("a write while another holds the database: %v", err)
	}
}

// The database is in the file it was asked for, whatever its folder is
// called.
func TestAFoldersNameNeverEndsThePath(t *testing.T) {
	for _, name := range []string{"plain", "a b", "note #2", "what?", "100%25", "caf\u00e9"} {
		path := filepath.Join(t.TempDir(), name, "preston.db")
		if runtime.GOOS == "windows" && name == "what?" {
			continue
		}
		d, err := db.Open(context.Background(), "sqlite://"+path)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if _, err := os.Stat(path); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		_ = d.Close()
	}
}
