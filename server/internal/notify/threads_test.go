package notify_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// note makes a note in a subnotebook, or with "" in someone's own Unfiled; thread
// pins a thread to it, as the first comment's author does.
func (w *world) note(role, subnotebook, title string) string {
	var in, unfiled any = subnotebook, nil
	if subnotebook == "" {
		in, unfiled = nil, w.users[role]
	}
	id := uuid.NewString()
	w.push(role, "note", id, map[string]any{"subnotebook_id": in, "unfiled_by": unfiled, "created_by": w.users[role], "title": title, "sort_key": "a1"})
	return id
}

func (w *world) thread(role, note string) string {
	id := uuid.NewString()
	w.push(role, "note_thread", id, map[string]any{"note_id": note, "created_by": w.users[role], "quote": "the first crack"})
	return id
}

func (w *world) threadComment(role, note, thread, body string) string {
	id := uuid.NewString()
	w.push(role, "note_comment", id, map[string]any{"note_id": note, "thread_id": thread, "author_id": w.users[role], "body": body})
	return id
}

func TestCommentsOnNotes(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.note("member", w.subnotebook, "Roasting schedule")
		thread := w.thread("member", note)
		w.threadComment("member", note, thread, "Which day?")
		w.run()
		// Nobody else is in the thread yet, and nobody was mentioned.
		want(t, w.inbox("owner"))

		// A mention tells that person, who then counts as in the thread.
		w.threadComment("member", note, thread, "Ask "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")

		// A reply tells who wrote there before, and nobody about their own.
		w.threadComment("owner", note, thread, "Tuesday")
		w.run()
		want(t, w.inbox("member"), "note_comment: Shawn commented on Roasting schedule")
		if got := w.inbox("owner"); len(got) != 1 {
			t.Fatalf("the owner heard about their own comment: %q", got)
		}

		// It leads to the thread.
		list, err := w.svc.List(w.ctx, w.users["member"], "", 10)
		must(t, err)
		url := list.Items[0].URL
		for _, part := range []string{"/subnotebooks/" + w.subnotebook + "?", "note=" + note, "thread=" + thread, "ws=" + w.ws} {
			if !strings.Contains(url, part) {
				t.Fatalf("url %q lacks %q", url, part)
			}
		}
	})
}

// A guest hears of a thread only on a subnotebook they are given, and no comment
// on a note tells anyone who could not open it.
func TestNoteCommentsReachOnlyWhoSeesTheNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		hidden := uuid.NewString()
		w.push("owner", "subnotebook", hidden, map[string]any{"name": "Hidden", "sort_key": "a1"})
		note := w.note("owner", hidden, "Secret")
		thread := w.thread("owner", note)
		w.threadComment("owner", note, thread, "Ask "+w.mention("guest"))
		w.run()
		want(t, w.inbox("guest"))
	})
}

// Sending the note to the trash takes its notifications out of lists, and
// they come back with it.
func TestNoteNotificationsFollowTheNote(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.note("member", w.subnotebook, "Roasting schedule")
		thread := w.thread("member", note)
		w.threadComment("member", note, thread, "Ask "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")
		w.push("member", "note", note, map[string]any{"deleted_at": "2026-11-03T00:00:00Z"})
		w.run()
		want(t, w.inbox("owner"))
	})
}

// A note's comment is Markdown: a mention in code tells
// nobody, the excerpt is its words without the marks, and a reference shows
// its title only to who may see it, as it is now.
func TestNoteCommentsAreMarkdown(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		private := uuid.NewString()
		w.push("owner", "subnotebook", private, map[string]any{"name": "Private", "sort_key": "a1"})
		secret := w.note("owner", private, "Secret plans")
		shared := w.note("owner", w.subnotebook, "The gate")
		note := w.note("owner", w.subnotebook, "Roasting schedule")
		thread := w.thread("owner", note)
		w.threadComment("owner", note, thread, "**Ask** "+w.mention("guest")+" and `"+w.mention("member")+"`:\n\n"+
			"- [ ] see [Old title](/subnotebooks/"+w.subnotebook+"?note="+shared+")\n- [x] and [note](/subnotebooks/"+private+"?note="+secret+")\n\n```\nrows: 6\n```")
		w.run()
		want(t, w.inbox("member"))
		want(t, w.inbox("guest"), "mention: Shawn mentioned you in Roasting schedule")
		list, err := w.svc.List(w.ctx, w.users["guest"], "", 10)
		must(t, err)
		if got := list.Items[0].Body; got != "Ask @Lee and @Dana: ☐ see The gate ☑ and a note rows: 6" {
			t.Fatalf("the guest's excerpt = %q", got)
		}
	})
}

// A thread on the note as a whole tells people as one on some words does.
func TestNoteWideThreadsTell(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.note("member", w.subnotebook, "Roasting schedule")
		thread := uuid.NewString()
		w.push("member", "note_thread", thread, map[string]any{"note_id": note, "created_by": w.users["member"], "quote": ""})
		w.threadComment("member", note, thread, "Is this note still right? "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")
		w.threadComment("owner", note, thread, "Yes")
		w.run()
		want(t, w.inbox("member"), "note_comment: Shawn commented on Roasting schedule")
	})
}

// Nobody hears of what is said on a note in someone's Unfiled: not as it is
// written, not when the note is filed right after, and not later.
func TestCommentsInUnfiledTellNobody(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.note("member", "", "Roasting schedule")
		thread := w.thread("member", note)
		w.threadComment("member", note, thread, "Ask "+w.mention("owner"))
		w.run()
		filed := func(subnotebook any) {
			w.push("member", "note", note, map[string]any{"subnotebook_id": subnotebook, "parent_id": nil})
		}
		filed(w.subnotebook)
		w.run()
		want(t, w.inbox("owner"))
		// Filed before the queue had its turn.
		quick := w.note("member", "", "On second thought")
		at := w.thread("member", quick)
		w.threadComment("member", quick, at, "Ask "+w.mention("owner"))
		w.push("member", "note", quick, map[string]any{"subnotebook_id": w.subnotebook})
		w.run()
		want(t, w.inbox("owner"))
		if w.stored("owner") != 0 || len(w.mail.take()) != 0 {
			t.Fatal("something is kept or was sent for the owner")
		}

		// What is said once it is filed does tell, and is taken back out of the
		// list with the note, not lost: it is there again when the note is.
		w.threadComment("member", note, thread, "Now, "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")
		filed(nil)
		want(t, w.inbox("owner"))
		if list, err := w.svc.List(w.ctx, w.users["owner"], "", 10); err != nil || list.Unread != 0 {
			t.Errorf("a notification they can't see is counted: %d, %v", list.Unread, err)
		}
		filed(w.subnotebook)
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")

		// Its maker's own list leads to it in Unfiled.
		w.threadComment("owner", note, thread, "Tuesday")
		w.run()
		filed(nil)
		list, err := w.svc.List(w.ctx, w.users["member"], "", 10)
		must(t, err)
		if len(list.Items) != 1 || !strings.HasPrefix(list.Items[0].URL, "/unfiled?") && !strings.Contains(list.Items[0].URL, "/unfiled?") {
			t.Errorf("its maker is told %+v", list.Items)
		}
	})
}

// A note without a title is named by its first words in what people are told.
func TestAnUntitledNoteIsNamedByItsFirstWords(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		note := w.note("member", w.subnotebook, "")
		w.push("member", "note", note, map[string]any{"body": "## Milk and *eggs*\n\nOn the way home."})
		w.threadComment("member", note, w.thread("member", note), "Right, "+w.mention("owner")+"?")
		empty := w.note("member", w.subnotebook, "")
		w.run()
		w.threadComment("member", empty, w.thread("member", empty), "And "+w.mention("owner")+"?")
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Untitled note", "mention: Dana mentioned you in Milk and eggs")
	})
}

// A comment that names hundreds of people who aren't there, between many links, doesn't keep
// everyone else's notifications waiting; those it names who are there hear of it.
func TestACommentNamingHundreds(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		in := w.talk("member", "The lighthouse")
		var body strings.Builder
		body.WriteString(w.mention("owner"))
		for i := range 120 {
			fmt.Fprintf(&body, " [note](/notes?note=%s)", w.note("member", w.subnotebook, "Rope"))
			for j := range 5 {
				fmt.Fprintf(&body, "@[a](user:n%d)", 5*i+j)
			}
		}
		w.comment("guest", in, body.String())
		start := time.Now()
		w.run()
		// 0.04 seconds, and 2 when each of them had words made to read.
		if took := time.Since(start); took > time.Second {
			t.Errorf("it took %v", took)
		}
		want(t, w.inbox("owner"), "mention: Lee mentioned you in The lighthouse")
	})
}
