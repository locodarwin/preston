package syncer_test

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// threadWorld is a subnotebook with a note, and a thread on it by the member.
func threadWorld(t *testing.T, w *world) (subnotebook, note, thread, comment string) {
	t.Helper()
	subnotebook, note, thread, comment = uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	main := topNote(subnotebook)
	for _, r := range w.push("owner", op("subnotebook", subnotebook, later(0), newSubnotebook("Garden")),
		op("note", main, later(1), newNote(subnotebook, nil, "Garden")),
		op("note", note, later(2), newNote(subnotebook, main, "Plan"))) {
		wantStatus(t, r, "applied")
	}
	for _, r := range w.push("member", op("note_thread", thread, later(3), map[string]any{
		"note_id": note, "created_by": w.users["member"], "quote": "the soil", "anchor": "pinned",
	}), op("note_comment", comment, later(4), map[string]any{
		"note_id": note, "thread_id": thread, "author_id": w.users["member"], "body": "Which soil?",
	})) {
		wantStatus(t, r, "applied")
	}
	return subnotebook, note, thread, comment
}

func TestNoteThreadsAreEveryones(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		_, _, thread, comment := threadWorld(t, w)

		// Anyone who can comment resolves and reopens a thread.
		wantStatus(t, w.push("owner", op("note_thread", thread, later(5), map[string]any{
			"resolved_at": "2026-11-03T00:00:00Z",
		}))[0], "applied")
		// Where it is pinned and the words it is on stay as they were.
		wantStatus(t, w.push("owner", op("note_thread", thread, later(6), map[string]any{"quote": "other words"}))[0], "rejected")
		wantStatus(t, w.push("owner", op("note_thread", thread, later(7), map[string]any{"anchor": "elsewhere"}))[0], "rejected")

		// A comment stays its author's; an admin may only delete it.
		wantStatus(t, w.push("owner", op("note_comment", comment, later(8), map[string]any{"body": "Mine now"}))[0], "rejected")
		wantStatus(t, w.push("owner", op("note_comment", comment, later(9), map[string]any{"deleted_at": "2026-11-03T00:00:00Z"}))[0], "applied")
	})
}

// A thread's comments are their authors' to delete, so deleting a thread that
// holds someone else's is for owners and admins.
func TestDeletingAThread(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		_, note, thread, _ := threadWorld(t, w)
		gone := map[string]any{"deleted_at": "2026-11-03T00:00:00Z"}
		// The member wrote all of it, so far: the owner's reply changes that.
		wantStatus(t, w.push("owner", op("note_comment", uuid.NewString(), later(5), map[string]any{
			"note_id": note, "thread_id": thread, "author_id": w.users["owner"], "body": "Mine",
		}))[0], "applied")
		wantStatus(t, w.push("member", op("note_thread", thread, later(6), gone))[0], "rejected")
		wantStatus(t, w.push("owner", op("note_thread", thread, later(7), gone))[0], "applied")

		// A thread of one's own words alone is one's own to delete.
		mine := uuid.NewString()
		wantStatus(t, w.push("member", op("note_thread", mine, later(8), map[string]any{
			"note_id": note, "created_by": w.users["member"], "quote": "more",
		}))[0], "applied")
		wantStatus(t, w.push("member", op("note_comment", uuid.NewString(), later(9), map[string]any{
			"note_id": note, "thread_id": mine, "author_id": w.users["member"], "body": "Mine",
		}))[0], "applied")
		wantStatus(t, w.push("member", op("note_thread", mine, later(10), gone))[0], "applied")
	})
}

func TestNoteCommentMustBeOnItsThreadsNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		subnotebook, _, thread, _ := threadWorld(t, w)
		other := uuid.NewString()
		wantStatus(t, w.push("owner", op("note", other, later(10), newNote(subnotebook, topNote(subnotebook), "Other")))[0], "applied")
		wantStatus(t, w.push("member", op("note_comment", uuid.NewString(), later(11), map[string]any{
			"note_id": other, "thread_id": thread, "author_id": w.users["member"], "body": "Astray",
		}))[0], "rejected")
	})
}

// A guest has only the threads of the subnotebooks they are given, as they have
// only those subnotebooks' notes, and can write in them.
func TestGuestsAndNoteThreads(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		guest := w.users["guest"]
		subnotebook, note, thread, _ := threadWorld(t, w)

		seen := func() map[string]int {
			snap, err := w.svc.Bootstrap(ctx, guest, w.ws)
			must(t, err)
			out := map[string]int{}
			for _, r := range snap.Rows {
				out[r.Entity]++
			}
			return out
		}
		if got := seen(); got["note_thread"] != 0 || got["note_comment"] != 0 {
			t.Fatalf("a guest without the subnotebook has its threads: %v", got)
		}
		wantStatus(t, w.push("guest", op("note_comment", uuid.NewString(), later(12), map[string]any{
			"note_id": note, "thread_id": thread, "author_id": guest, "body": "Let me in",
		}))[0], "rejected")

		w.share(subnotebook, true)
		if got := seen(); got["note_thread"] != 1 || got["note_comment"] != 1 {
			t.Fatalf("a guest with the subnotebook lacks its threads: %v", got)
		}
		wantStatus(t, w.push("guest", op("note_comment", uuid.NewString(), later(13), map[string]any{
			"note_id": note, "thread_id": thread, "author_id": guest, "body": "Now I can",
		}))[0], "applied")
	})
}

// A thread on the note as a whole has no words and no pin. Anyone who can
// comment makes one, a guest on a subnotebook they are given included.
func TestNoteWideThreads(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		member, guest := w.users["member"], w.users["guest"]
		subnotebook, note, _, _ := threadWorld(t, w)
		whole, comment := uuid.NewString(), uuid.NewString()
		for _, r := range w.push("member", op("note_thread", whole, later(10), map[string]any{
			"note_id": note, "created_by": member, "quote": "",
		}), op("note_comment", comment, later(11), map[string]any{
			"note_id": note, "thread_id": whole, "author_id": member, "body": "Is this **still** right?",
		})) {
			wantStatus(t, r, "applied")
		}
		// It stays on the whole note, and is resolved like any other.
		wantStatus(t, w.push("owner", op("note_thread", whole, later(12), map[string]any{"quote": "some words"}))[0], "rejected")
		wantStatus(t, w.push("owner", op("note_thread", whole, later(13), map[string]any{"resolved_at": "2026-11-03T00:00:00Z"}))[0], "applied")

		w.share(subnotebook, true)
		wantStatus(t, w.push("guest", op("note_thread", uuid.NewString(), later(14), map[string]any{
			"note_id": note, "created_by": guest, "quote": "",
		}))[0], "applied")
		snap, err := w.svc.Bootstrap(ctx, guest, w.ws)
		must(t, err)
		if r := find(snap.Rows, "note_thread", whole); r == nil || r.Fields["quote"] != "" || r.Fields["anchor"] != "" {
			t.Fatalf("the guest's copy of the thread: %+v", r)
		}
	})
}
