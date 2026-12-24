package syncer_test

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// TestCompactionSendsLateDevicesBack has a laptop go offline with an
// edit unsent while the log moves on and is compacted. When it comes
// back it pushes, is told to bootstrap, and its edit is in what it gets;
// a device that kept up is not disturbed.
func TestCompactionSendsLateDevicesBack(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		owner := w.users["owner"]
		subnotebook, note := uuid.NewString(), uuid.NewString()
		now := time.Now()
		for _, r := range w.push("owner",
			op("subnotebook", subnotebook, hlcAt(now, "own1"), newSubnotebook("Garden")),
			op("note", note, hlcAt(now.Add(time.Millisecond), "own1"), newNote(subnotebook, nil, "Water")),
		) {
			wantStatus(t, r, "applied")
		}
		snap, err := w.svc.Bootstrap(ctx, owner, w.ws)
		must(t, err)
		laptopSeq := snap.Seq
		// Made offline, sent only when the laptop is back.
		unsent := op("note", note, hlcAt(now.Add(2*time.Millisecond), "lap1"), map[string]any{"title": "Water the beans"})

		for _, r := range w.push("owner",
			op("note", uuid.NewString(), hlcAt(now.Add(3*time.Millisecond), "own1"), newNote(subnotebook, nil, "Weed")),
			op("note", note, hlcAt(now.Add(4*time.Millisecond), "own1"), map[string]any{"aliases": []any{"Before noon"}}),
		) {
			wantStatus(t, r, "applied")
		}
		current, err := w.st.GetChangeSeq(ctx, w.ws)
		must(t, err)

		// Nothing is old enough yet.
		got, err := w.svc.Compact(ctx, time.Now())
		must(t, err)
		if got.Changes != 0 {
			t.Fatalf("compacted %d fresh changes", got.Changes)
		}
		got, err = w.svc.Compact(ctx, time.Now().Add(syncer.LogKeep+time.Hour))
		must(t, err)
		if got.Changes != current {
			t.Fatalf("compacted %d changes, want %d", got.Changes, current)
		}

		// A device that had pulled everything carries on.
		if _, err := w.svc.Pull(ctx, owner, w.ws, current); err != nil {
			t.Fatalf("pull from the top of the log: %v", err)
		}
		// The laptop sends its edit first, as the app does on reconnect,
		// then is told it is too far behind.
		wantStatus(t, w.push("owner", unsent)[0], "applied")
		if _, err := w.svc.Pull(ctx, owner, w.ws, laptopSeq); apperr.KindOf(err) != apperr.Gone {
			t.Fatalf("pull from below the floor = %v, want Gone", err)
		}
		snap, err = w.svc.Bootstrap(ctx, owner, w.ws)
		must(t, err)
		var title, aliases any
		for _, r := range snap.Rows {
			if r.ID == note {
				title, aliases = r.Fields["title"], r.Fields["aliases"]
			}
		}
		if title != "Water the beans" || fmt.Sprint(aliases) != `["Before noon"]` {
			t.Fatalf("after bootstrapping again the note is %q / %v, want the laptop's title and the owner's aliases", title, aliases)
		}
		if _, err := w.svc.Pull(ctx, owner, w.ws, snap.Seq); err != nil {
			t.Fatalf("pull after bootstrapping again: %v", err)
		}

		// Long after, the op IDs are forgotten too; the laptop's edit sent
		// again (its answer lost) still changes nothing.
		got, err = w.svc.Compact(ctx, time.Now().Add(100*24*time.Hour))
		must(t, err)
		if got.Ops == 0 {
			t.Fatal("no op IDs were forgotten")
		}
		before, err := w.st.GetChangeSeq(ctx, w.ws)
		must(t, err)
		wantStatus(t, w.push("owner", unsent)[0], "applied")
		if after, err := w.st.GetChangeSeq(ctx, w.ws); err != nil || after != before {
			t.Fatalf("an op sent again logged a change: seq %d -> %d (%v)", before, after, err)
		}
	})
}

func TestEpoch(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		snap, err := w.svc.Bootstrap(ctx, w.users["owner"], w.ws)
		must(t, err)
		if snap.Epoch == "" {
			t.Fatal("bootstrap gave no epoch")
		}
		must(t, w.svc.CheckEpoch(ctx, snap.Epoch))
		for _, e := range []string{"", "another"} {
			if err := w.svc.CheckEpoch(ctx, e); apperr.KindOf(err) != apperr.Gone {
				t.Errorf("epoch %q: %v, want Gone", e, err)
			}
		}
		// A restore writes a new one, which a restarted server reads.
		must(t, w.st.SetInstanceSetting(ctx, store.SyncEpochKey, "restored"))
		fresh := syncer.New(w.st, nil, nil)
		if err := fresh.CheckEpoch(ctx, snap.Epoch); apperr.KindOf(err) != apperr.Gone {
			t.Errorf("old epoch after a restore: %v, want Gone", err)
		}
	})
}

func TestCheckSchema(t *testing.T) {
	if err := syncer.CheckSchema(syncer.Schema); err != nil {
		t.Errorf("current schema: %v", err)
	}
	// 0 is a request that names none.
	for _, v := range []int{0, syncer.Schema - 1, syncer.Schema + 1} {
		if err := syncer.CheckSchema(v); apperr.KindOf(err) != apperr.UpdateRequired {
			t.Errorf("schema %d: %v, want UpdateRequired", v, err)
		}
	}
}

// fingerprints records the synced fields each schema version had. When
// this test fails, the fields have changed: if an app from before the
// change could send ops this server refuses or misreads (a new required
// field, a renamed one), raise syncer.Schema and SYNC_SCHEMA in
// web/src/lib/sync/entities.ts and add the new fingerprint; otherwise
// update the current one.
//
// The tags of notes and templates came in 1: an app from before them names none, so its
// edits leave them alone (TestAnOlderDeviceLeavesTagsAlone, TestTagsOfATemplateMerge).
// Then who last changed a note, which only the server sets, and saved searches, which such
// an app passes over. Then the day of a daily note, which such an app neither sends nor
// changes: it shows the note as one without a title (TestADayOnAnOlderDevice).
// Then icons, how a subnotebook is sorted, pinned and archived notes, and favorites: such an
// app sends none of them, lists every note by hand, and passes over favorites.
// Then more kinds of shapes in a drawing, groups and layers among them. Such an app draws one
// it does not know as a box, and keeps what it does not know of a style.
var fingerprints = map[int]string{
	1: "7f6111dadbb92f8c",
}

func TestSchemaFingerprint(t *testing.T) {
	if got := syncer.Fingerprint(); fingerprints[syncer.Schema] != got {
		t.Errorf("the synced fields changed (fingerprint %s, recorded %q for schema %d); see fingerprints", got, fingerprints[syncer.Schema], syncer.Schema)
	}
	src, err := os.ReadFile("../../../web/src/lib/sync/entities.ts")
	must(t, err)
	m := regexp.MustCompile(`export const SYNC_SCHEMA = (\d+);`).FindSubmatch(src)
	if m == nil || string(m[1]) != strconv.Itoa(syncer.Schema) {
		t.Errorf("entities.ts has SYNC_SCHEMA %q, want %d", m, syncer.Schema)
	}
}
