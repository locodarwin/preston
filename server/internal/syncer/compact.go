package syncer

import (
	"context"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

const (
	// LogKeep is how long the change log keeps a change. A device that
	// has not pulled for longer bootstraps again; its unsent edits are
	// pushed first and are in the copy it gets.
	LogKeep = 30 * 24 * time.Hour
	// opsKeep is how long an applied op's ID is remembered, so a retry
	// changes nothing twice. An op retried later still changes nothing
	// where its row is as it left it, since the merge takes only newer
	// clocks. Words and lists, which go together whatever the clocks, could
	// then be put in once more. So it is kept longer than the log, for devices
	// that come back after a long time with a push whose answer they never got.
	opsKeep = 90 * 24 * time.Hour
)

// Compacted is what one compaction removed.
type Compacted struct {
	Changes, Ops int64
}

// Compact deletes the changes logged before now less LogKeep, and the op
// IDs older than opsKeep. Each notebook's log floor is raised in the same transaction as
// its delete, so a pull never skips a change without being told to
// bootstrap.
func (s *Service) Compact(ctx context.Context, now time.Time) (Compacted, error) {
	var out Compacted
	ids, err := s.st.ListAllNotebookIDs(ctx)
	if err != nil {
		return out, err
	}
	before := now.Add(-LogKeep).UTC()
	for _, ws := range ids {
		var n int64
		err := s.st.InTx(ctx, func(q store.Queries) error {
			n = 0
			floor, err := q.CompactionFloor(ctx, sqlitedb.CompactionFloorParams{NotebookID: ws, Before: before})
			if err != nil || floor == 0 {
				return err
			}
			if err := q.RaiseLogFloor(ctx, sqlitedb.RaiseLogFloorParams{ID: ws, Floor: floor}); err != nil {
				return err
			}
			n, err = q.DeleteChangesThrough(ctx, sqlitedb.DeleteChangesThroughParams{NotebookID: ws, Seq: floor})
			return err
		})
		if err != nil {
			return out, err
		}
		out.Changes += n
	}
	n, err := s.st.DeleteOldAppliedOps(ctx, now.Add(-opsKeep).UTC())
	out.Ops = n
	return out, err
}

// Epoch is the instance's sync epoch, made on first use. Bootstrap hands
// it out and every pull sends it back; it changes when the database is
// restored from a backup, which makes every device bootstrap again.
func (s *Service) Epoch(ctx context.Context) (string, error) {
	s.epochMu.Lock()
	defer s.epochMu.Unlock()
	if s.epoch != "" {
		return s.epoch, nil
	}
	v, err := s.st.InitInstanceSetting(ctx, store.SyncEpochKey, uuid.Must(uuid.NewV7()).String())
	if err != nil {
		return "", err
	}
	s.epoch = v
	return v, nil
}

// CheckEpoch fails with Gone unless a device's epoch is the instance's:
// its copy came from a database that has since been restored, or from
// before epochs existed, and it must bootstrap again.
func (s *Service) CheckEpoch(ctx context.Context, deviceEpoch string) error {
	current, err := s.Epoch(ctx)
	if err != nil {
		return err
	}
	if deviceEpoch != current {
		return outOfStep()
	}
	return nil
}

// CheckSchema fails with UpdateRequired unless a push comes from an app
// that syncs this server's version of the entities. It is checked before
// any op, so a refused push changes nothing and the device keeps every
// op to send once it has reloaded. Version 0 is a request that names none,
// refused like any other.
func CheckSchema(version int) error {
	if version != Schema {
		return apperr.New(apperr.UpdateRequired, "A new version of Preston is available. Reload to keep syncing; your changes are kept until then.")
	}
	return nil
}
