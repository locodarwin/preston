package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"

	"github.com/locodarwin/preston/server/internal/keyfile"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

const (
	// keyCheckSetting is a value sealed with the data directory's key, kept
	// in the database, to tell at start that secret.key is the one that
	// sealed what the database holds.
	keyCheckSetting = "secret_key_check"
	keyCheckPurpose = "secret.key check"
)

// checkSecretKey refuses to start when secret.key doesn't open what Preston
// sealed in the database, before anything is sealed with it: as when the data
// directory mounted isn't this database's, or another --data-dir is pointed
// at the same Postgres. Starting then would make a new key and seal with it,
// and nobody could open what the old one sealed. forget
// (PRESTON_FORGET_SEALED) starts anyway, giving those secrets up, and from
// then on the key at hand is the one checked.
func checkSecretKey(ctx context.Context, st *store.Store, secrets *keyfile.Key, forget bool, log *slog.Logger) error {
	stored, err := st.GetInstanceSetting(ctx, keyCheckSetting)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("checking secret.key: %w", err)
	}
	if err == nil {
		_, err := secrets.Open(stored, keyCheckPurpose)
		switch {
		case errors.Is(err, keyfile.ErrUnreadable) && !forget:
			return fmt.Errorf("%s doesn't open the secrets this Preston sealed in its database (authenticator apps, the organization sign-in's client secret and the language model's key), as when the data directory isn't the one this database was used with. Preston won't start, so as not to lose them or seal more with another key. Put this database's %s back in the data directory; or, to give those secrets up and make new ones as they are used, start once with PRESTON_FORGET_SEALED=on", secrets.Path(), keyfile.Name)
		case errors.Is(err, keyfile.ErrUnreadable):
			log.Warn("PRESTON_FORGET_SEALED is on: starting with a secret.key that doesn't open the secrets sealed in the database, which are given up; turn the setting off again", "key", secrets.Path())
		case err != nil:
			return fmt.Errorf("checking secret.key: %w", err)
		default:
			if forget {
				log.Warn("PRESTON_FORGET_SEALED is on, but secret.key opens what Preston sealed, so nothing was given up; turn the setting off")
			}
			return nil
		}
	}
	check, err := secrets.Seal("preston", keyCheckPurpose)
	if err != nil {
		return fmt.Errorf("checking secret.key: %w", err)
	}
	return st.UpsertInstanceSetting(ctx, sqlitedb.UpsertInstanceSettingParams{Key: keyCheckSetting, Value: check, UpdatedAt: store.Now()})
}
