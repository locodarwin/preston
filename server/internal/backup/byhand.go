package backup

// Someone may put an older copy of the database back by hand, with the server
// stopped, instead of with "preston restore", and nothing in such a copy says so.
// The server therefore counts in the database, and in a small file beside it,
// each time it starts and stops and after each backup it makes. A database that
// has counted less than the file says is an older one, and gets a new sync
// epoch as a restored one does. docs/hosting.md says what this does not catch.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/store"
)

// keyCount is the instance setting with the count.
const keyCount = "database_count"

// counted is what the file holds: whose count it is, and how far.
type counted struct {
	Epoch string `json:"epoch"`
	Count int64  `json:"count"`
}

func countFile(dataDir string) string { return filepath.Join(dataDir, "database-count.json") }

// NoticePutBack looks, as the server starts, whether the database is an older
// one put back by hand, and then counts the start.
func NoticePutBack(ctx context.Context, st *store.Store, dataDir string, log *slog.Logger) error {
	if _, err := st.InitInstanceSetting(ctx, store.SyncEpochKey, uuid.Must(uuid.NewV7()).String()); err != nil {
		return err
	}
	file, err := readCount(dataDir)
	if err != nil {
		return err
	}
	epoch, count, err := countOf(ctx, st)
	if err != nil {
		return err
	}
	if epoch == file.Epoch && count < file.Count {
		log.Warn("the database is an older copy than the server last had, so every device will load its notebooks afresh")
		if err := st.NoteRestore(ctx, time.Time{}); err != nil {
			return err
		}
	}
	// A full disk must not keep the server from starting.
	if err := Count(ctx, st, dataDir); err != nil {
		log.Warn("count the database", "err", err)
	}
	return nil
}

// Count adds one to the count: first in the database, so that the file is never
// ahead of the database it is about.
func Count(ctx context.Context, st *store.Store, dataDir string) error {
	file, err := readCount(dataDir)
	if err != nil {
		return err
	}
	epoch, count, err := countOf(ctx, st)
	if err != nil {
		return err
	}
	if epoch == file.Epoch {
		count = max(count, file.Count)
	}
	count++
	if err := st.SetInstanceSetting(ctx, keyCount, strconv.FormatInt(count, 10)); err != nil {
		return err
	}
	raw, err := json.Marshal(counted{Epoch: epoch, Count: count})
	if err != nil {
		return err
	}
	// Written beside it and put in its place, so that it is never half there.
	next := countFile(dataDir) + ".new"
	defer func() { _ = os.Remove(next) }()
	if err := os.WriteFile(next, raw, 0o600); err != nil {
		return fmt.Errorf("count the database: %w", err)
	}
	if err := syncFile(next); err != nil {
		return err
	}
	return os.Rename(next, countFile(dataDir))
}

func countOf(ctx context.Context, st *store.Store) (epoch string, count int64, err error) {
	if epoch, _, err = st.InstanceSetting(ctx, store.SyncEpochKey); err != nil {
		return "", 0, err
	}
	v, ok, err := st.InstanceSetting(ctx, keyCount)
	if err != nil || !ok {
		return epoch, 0, err
	}
	count, err = strconv.ParseInt(v, 10, 64)
	return epoch, count, err
}

// readCount reads the file. One that is missing, or can't be read as what it
// should be, says nothing.
func readCount(dataDir string) (counted, error) {
	raw, err := os.ReadFile(countFile(dataDir))
	if errors.Is(err, fs.ErrNotExist) {
		return counted{}, nil
	}
	if err != nil {
		return counted{}, err
	}
	var c counted
	if json.Unmarshal(raw, &c) != nil {
		return counted{}, nil
	}
	return c, nil
}
