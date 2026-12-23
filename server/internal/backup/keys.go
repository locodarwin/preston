package backup

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/db"
)

// partialSuffix ends the name of a backup being written.
const partialSuffix = ".partial"

// abandoned is how old an unfinished backup is when whoever wrote it must
// have died: no backup takes a day.
const abandoned = 24 * time.Hour

// ErrUnderWay means a backup is being made, and what it will name is not
// known yet.
var ErrUnderWay = errors.New("a backup is being made")

// StorageKeys lists every file that a backup in dir names. A backup holds
// rows and not the files they name, so those stay on the disk for as long as
// the backup does; otherwise a restored note would have lost the files
// removed since. Read the database's own keys first: a backup made meanwhile
// is then either listed here or still under way, which is ErrUnderWay.
func StorageKeys(ctx context.Context, dir string) (map[string]bool, error) {
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), partialSuffix) && !isAbandoned(e) {
			return nil, ErrUnderWay
		}
	}
	list, err := List(dir)
	if err != nil {
		return nil, err
	}
	keys := map[string]bool{}
	for _, b := range list {
		err := addKeys(ctx, filepath.Join(dir, b.Name), keys)
		if errors.Is(err, fs.ErrNotExist) {
			continue // pruned meanwhile
		}
		if err != nil {
			return nil, fmt.Errorf("read which files the backup %s names: %w", b.Name, err)
		}
	}
	return keys, nil
}

// isAbandoned says whether an unfinished backup's writer has died.
func isAbandoned(e fs.DirEntry) bool {
	info, err := e.Info()
	return err == nil && time.Since(info.ModTime()) > abandoned
}

// named are the columns that name files, in any version of the database.
var named = []struct{ table, column string }{
	{"page_attachments", "storage_key"}, {"file_versions", "storage_key"}, {"users", "avatar"},
}

// addKeys adds the files a backup names to keys. The backup is only read,
// at the version it was made at.
func addKeys(ctx context.Context, path string, keys map[string]bool) error {
	if _, err := os.Stat(path); err != nil {
		return err
	}
	d, err := sql.Open("sqlite", db.FileURI(path)+"?mode=ro&immutable=1")
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	for _, n := range named {
		var has int
		if err := d.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_table_info(?) WHERE name = ?", n.table, n.column).Scan(&has); err != nil {
			return err
		}
		if has == 0 {
			continue
		}
		if err := addColumn(ctx, d, "SELECT "+n.column+" FROM "+n.table+" WHERE "+n.column+" IS NOT NULL", keys); err != nil {
			return err
		}
	}
	return nil
}

func addColumn(ctx context.Context, d *sql.DB, query string, keys map[string]bool) error {
	rows, err := d.QueryContext(ctx, query)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return err
		}
		keys[key] = true
	}
	return rows.Err()
}
