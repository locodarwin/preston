package syncer_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// However often a note is written whole in a day it keeps 500 versions, the
// newest of them, and of those no more than maxHistory bytes; the newest
// stays even when it alone is larger.
func TestANotesHistoryIsBounded(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		subnotebook := w.subnotebook("House")
		start := time.Now().UTC().Truncate(24 * time.Hour).Add(-12 * time.Hour)
		now := start
		w.svc.SetNow(func() time.Time { return now })
		main := topNote(subnotebook)
		w.push("owner", op("note", main, hlcAt(now, "a"), newNote(subnotebook, nil, "")))
		write := func(i int, body string) {
			t.Helper()
			now = start.Add(time.Duration(i) * time.Second)
			wantStatus(t, w.push("owner", op("note", main, hlcAt(now, "a"), map[string]any{"body": body}))[0], "applied")
		}
		history := func() []syncer.NoteVersion {
			t.Helper()
			v, err := w.svc.NoteVersions(context.Background(), w.users["owner"], w.ws, main)
			must(t, err)
			return v
		}
		for i := range 520 {
			write(i, fmt.Sprintf("Version %d", i))
		}
		var kept int
		must(t, d.QueryRowContext(context.Background(), rebind(d, "SELECT COUNT(*) FROM note_versions WHERE note_id = ?"), main).Scan(&kept))
		if v := history(); kept != 500 || v[0].Body != "Version 519" || v[499].Body != "Version 20" {
			t.Fatalf("kept %d, newest %q, oldest %q", kept, v[0].Body, v[len(v)-1].Body)
		}

		syncer.SetMaxHistory(t, 10_000)
		big := strings.Repeat("x", 3_000)
		for i := range 5 {
			write(600+i, fmt.Sprintf("%s %d", big, i))
		}
		v := history()
		if len(v) != 3 || !strings.HasSuffix(v[0].Body, " 4") || !strings.HasSuffix(v[2].Body, " 2") {
			t.Fatalf("with 10 KB of history kept %d versions, newest ending %q", len(v), v[0].Body[len(v[0].Body)-2:])
		}
		write(700, strings.Repeat("y", 20_000))
		if v := history(); len(v) != 1 || len(v[0].Body) != 20_000 {
			t.Fatalf("a version larger than the whole cap: kept %d", len(v))
		}
	})
}

// A text's history is one version for each editing session: a person's
// edits with short gaps, until someone else's.
func TestATextsHistoryIsOneVersionPerSession(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		subnotebook := w.subnotebook("House")
		now := time.Now().UTC().Truncate(time.Millisecond)
		w.svc.SetNow(func() time.Time { return now })
		start := now
		id, fields, row, versionsOf := topNote(subnotebook), newNote(subnotebook, nil, ""), noteRow, w.svc.NoteVersions
		wantStatus(t, w.push("owner", op("note", id, hlcAt(now, "a"), fields))[0], "applied")
		var updates [][]byte
		for i, s := range []struct {
			role string
			at   time.Duration
			md   string
		}{
			{"owner", 0, "One"}, {"owner", time.Minute, "One two"},
			{"member", 2 * time.Minute, "One two three"},
			{"owner", 10 * time.Minute, "Four"},
		} {
			now = start.Add(s.at)
			u := edit(t, uint64(50+i), s.md, updates...)
			updates = append(updates, u)
			wantStatus(t, w.push(s.role, op("note_update", uuid.NewString(), hlcAt(now, s.role), row(id, u)))[0], "applied")
		}
		// A body written whole, as a restore writes it, is a version of
		// its own even within the owner's session.
		now = start.Add(11 * time.Minute)
		wantStatus(t, w.push("owner", op("note", id, hlcAt(now, "a"), map[string]any{"body": "One two"}))[0], "applied")

		versions, err := versionsOf(ctx, w.users["owner"], w.ws, id)
		must(t, err)
		var got []string
		for _, v := range versions {
			got = append(got, v.ActorName+": "+v.Body)
		}
		want := []string{"owner: One two", "owner: Four", "member: One two three", "owner: One two"}
		if !slices.Equal(got, want) {
			t.Fatalf("history = %q, want %q", got, want)
		}
		// Someone who cannot see it, or a notebook it is not in, gets
		// the answer of one that does not exist.
		other := newWorld(t, d)
		for what, ask := range map[string][3]string{
			"one that does not exist": {w.users["owner"], w.ws, uuid.NewString()},
			"a guest without it":      {w.users["guest"], w.ws, id},
			"another notebook":        {other.users["owner"], other.ws, id},
		} {
			if _, err := versionsOf(ctx, ask[0], ask[1], ask[2]); apperr.KindOf(err) != apperr.NotFound {
				t.Errorf("the history of %s: %v", what, err)
			}
		}
		w.share(subnotebook, true)
		if v, err := versionsOf(ctx, w.users["guest"], w.ws, id); err != nil || len(v) != len(want) {
			t.Errorf("a guest with the subnotebook gets %d versions, %v", len(v), err)
		}
	})
}
