package db_test

import (
	"context"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// The address and key of a language model go, and those of a speech server stay. Nobody has it
// turned on any more until they do so again.
func TestOnlySpeechIsLeft(t *testing.T) {
	for name, c := range map[string]struct {
		value string
		stays int
	}{
		"a model alone":     {`{"answers":{"address":"http://a/v1","model":"m","key":"k"},"meaning":{"address":"","model":""},"speech":{"address":"","model":""}}`, 0},
		"a speech server":   {`{"speech":{"address":"http://s/v1","model":"w","key":"k"}}`, 1},
		"both":              {`{"answers":{"address":"http://a/v1","model":"m"},"meaning":{"address":"","model":""},"speech":{"address":"https://s/v1","model":"w"}}`, 1},
		"another's setting": {``, 0},
	} {
		t.Run(name, func(t *testing.T) {
			dbtest.EachURL(t, func(t *testing.T, rawURL string) {
				ctx := context.Background()
				d, err := db.Open(ctx, rawURL)
				if err != nil {
					t.Fatal(err)
				}
				defer func() { _ = d.Close() }()
				if n, err := d.MigrateTo(ctx, 9); err != nil || n != 9 {
					t.Fatalf("to the ninth: %d, %v", n, err)
				}
				const now = "'2026-01-02 03:04:05'"
				all := []string{
					"INSERT INTO instance_setting (key, value, updated_at) VALUES ('theme', '{}', " + now + ")",
					"INSERT INTO asking_consents (id, address, given_by, created_at) VALUES ('n', 'a', 'ann', " + now + ")",
				}
				if c.value != "" {
					all = append(all, "INSERT INTO instance_setting (key, value, updated_at) VALUES ('asking', '"+c.value+"', "+now+")")
				}
				for _, q := range all {
					if _, err := d.ExecContext(ctx, q); err != nil {
						t.Fatalf("%s: %v", q, err)
					}
				}
				if _, err := d.Migrate(ctx); err != nil {
					t.Fatal(err)
				}
				for q, want := range map[string]int{
					"SELECT COUNT(*) FROM instance_setting WHERE key = 'asking'": c.stays,
					"SELECT COUNT(*) FROM instance_setting WHERE key = 'theme'":  1,
					"SELECT COUNT(*) FROM asking_consents":                       0,
				} {
					var n int
					if err := d.QueryRowContext(ctx, q).Scan(&n); err != nil || n != want {
						t.Errorf("%s: %d, %v, want %d", q, n, err, want)
					}
				}
				if err := d.MigrateDownTo(ctx, 9); err != nil {
					t.Fatal(err)
				}
				if _, err := d.Migrate(ctx); err != nil {
					t.Fatal(err)
				}
			})
		})
	}
}
