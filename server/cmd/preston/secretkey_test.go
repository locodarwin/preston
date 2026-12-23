package main

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/store"
)

// Preston won't start with a secret.key that doesn't open what it sealed in
// the database, and makes and seals nothing first; PRESTON_FORGET_SEALED starts
// it anyway, and from then on that key is the one checked.
func TestStartWantsTheKeyThatSealed(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		log := slog.New(slog.NewTextHandler(io.Discard, nil))
		st := store.New(d)
		right, wrong := t.TempDir(), t.TempDir()
		start := func(dir string, forget bool) error {
			return checkSecretKey(ctx, st, keyfile.At(dir), forget, log)
		}
		stored := func() string {
			v, _ := st.GetInstanceSetting(ctx, keyCheckSetting)
			return v
		}

		// A new database: the key is made, and checked from then on.
		if err := start(right, false); err != nil || stored() == "" {
			t.Fatalf("first start: %v", err)
		}
		if err := start(right, false); err != nil {
			t.Fatalf("again: %v", err)
		}
		check := stored()
		err := start(wrong, false)
		if err == nil || !strings.Contains(err.Error(), "PRESTON_FORGET_SEALED") || !strings.Contains(err.Error(), filepath.Join(wrong, keyfile.Name)) {
			t.Fatalf("another key: %v", err)
		}
		if _, err := os.Stat(filepath.Join(wrong, keyfile.Name)); !os.IsNotExist(err) || stored() != check {
			t.Fatal("refused, but made a key or changed the check")
		}

		// Given up on purpose: that key is checked from then on.
		if err := start(wrong, true); err != nil {
			t.Fatalf("forgetting: %v", err)
		}
		if err := start(wrong, false); err != nil {
			t.Fatalf("after forgetting: %v", err)
		}
		if err := start(right, false); err == nil {
			t.Fatal("the old key still passes")
		}
	})
}
