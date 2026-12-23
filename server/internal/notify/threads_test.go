package notify_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// page makes a page in a project, or with "" in someone's own Unfiled; thread
// pins a thread to it, as the first comment's author does.
func (w *world) page(role, project, title string) string {
	var in, unfiled any = project, nil
	if project == "" {
		in, unfiled = nil, w.users[role]
	}
	id := uuid.NewString()
	w.push(role, "page", id, map[string]any{"project_id": in, "unfiled_by": unfiled, "created_by": w.users[role], "title": title, "sort_key": "a1"})
	return id
}

func (w *world) thread(role, page string) string {
	id := uuid.NewString()
	w.push(role, "page_thread", id, map[string]any{"page_id": page, "created_by": w.users[role], "quote": "the first crack"})
	return id
}

func (w *world) threadComment(role, page, thread, body string) string {
	id := uuid.NewString()
	w.push(role, "page_comment", id, map[string]any{"page_id": page, "thread_id": thread, "author_id": w.users[role], "body": body})
	return id
}

func TestCommentsOnPages(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		page := w.page("member", w.project, "Roasting schedule")
		thread := w.thread("member", page)
		w.threadComment("member", page, thread, "Which day?")
		w.run()
		// Nobody else is in the thread yet, and nobody was mentioned.
		want(t, w.inbox("owner"))

		// A mention tells that person, who then counts as in the thread.
		w.threadComment("member", page, thread, "Ask "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")

		// A reply tells who wrote there before, and nobody about their own.
		w.threadComment("owner", page, thread, "Tuesday")
		w.run()
		want(t, w.inbox("member"), "page_comment: Shawn commented on Roasting schedule")
		if got := w.inbox("owner"); len(got) != 1 {
			t.Fatalf("the owner heard about their own comment: %q", got)
		}

		// It leads to the thread.
		list, err := w.svc.List(w.ctx, w.users["member"], "", 10)
		must(t, err)
		url := list.Items[0].URL
		for _, part := range []string{"/projects/" + w.project + "?", "page=" + page, "thread=" + thread, "ws=" + w.ws} {
			if !strings.Contains(url, part) {
				t.Fatalf("url %q lacks %q", url, part)
			}
		}
	})
}

// A guest hears of a thread only on a project they are given, and no comment
// on a page tells anyone who could not open it.
func TestPageCommentsReachOnlyWhoSeesThePage(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		hidden := uuid.NewString()
		w.push("owner", "project", hidden, map[string]any{"name": "Hidden", "sort_key": "a1"})
		page := w.page("owner", hidden, "Secret")
		thread := w.thread("owner", page)
		w.threadComment("owner", page, thread, "Ask "+w.mention("guest"))
		w.run()
		want(t, w.inbox("guest"))
	})
}

// Sending the page to the trash takes its notifications out of lists, and
// they come back with it.
func TestPageNotificationsFollowThePage(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		page := w.page("member", w.project, "Roasting schedule")
		thread := w.thread("member", page)
		w.threadComment("member", page, thread, "Ask "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")
		w.push("member", "page", page, map[string]any{"deleted_at": "2026-11-03T00:00:00Z"})
		w.run()
		want(t, w.inbox("owner"))
	})
}

// A page's comment is Markdown: a mention in code tells
// nobody, the excerpt is its words without the marks, and a reference shows
// its title only to who may see it, as it is now.
func TestPageCommentsAreMarkdown(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		private := uuid.NewString()
		w.push("owner", "project", private, map[string]any{"name": "Private", "sort_key": "a1"})
		secret := w.page("owner", private, "Secret plans")
		shared := w.page("owner", w.project, "The gate")
		page := w.page("owner", w.project, "Roasting schedule")
		thread := w.thread("owner", page)
		w.threadComment("owner", page, thread, "**Ask** "+w.mention("guest")+" and `"+w.mention("member")+"`:\n\n"+
			"- [ ] see [Old title](/projects/"+w.project+"?page="+shared+")\n- [x] and [page](/projects/"+private+"?page="+secret+")\n\n```\nrows: 6\n```")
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

// A thread on the page as a whole tells people as one on some words does.
func TestPageWideThreadsTell(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		page := w.page("member", w.project, "Roasting schedule")
		thread := uuid.NewString()
		w.push("member", "page_thread", thread, map[string]any{"page_id": page, "created_by": w.users["member"], "quote": ""})
		w.threadComment("member", page, thread, "Is this page still right? "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")
		w.threadComment("owner", page, thread, "Yes")
		w.run()
		want(t, w.inbox("member"), "page_comment: Shawn commented on Roasting schedule")
	})
}

// Nobody hears of what is said on a page in someone's Unfiled: not as it is
// written, not when the page is filed right after, and not later.
func TestCommentsInUnfiledTellNobody(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		page := w.page("member", "", "Roasting schedule")
		thread := w.thread("member", page)
		w.threadComment("member", page, thread, "Ask "+w.mention("owner"))
		w.run()
		filed := func(project any) {
			w.push("member", "page", page, map[string]any{"project_id": project, "parent_id": nil})
		}
		filed(w.project)
		w.run()
		want(t, w.inbox("owner"))
		// Filed before the queue had its turn.
		quick := w.page("member", "", "On second thought")
		at := w.thread("member", quick)
		w.threadComment("member", quick, at, "Ask "+w.mention("owner"))
		w.push("member", "page", quick, map[string]any{"project_id": w.project})
		w.run()
		want(t, w.inbox("owner"))
		if w.stored("owner") != 0 || len(w.mail.take()) != 0 {
			t.Fatal("something is kept or was sent for the owner")
		}

		// What is said once it is filed does tell, and is taken back out of the
		// list with the page, not lost: it is there again when the page is.
		w.threadComment("member", page, thread, "Now, "+w.mention("owner"))
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")
		filed(nil)
		want(t, w.inbox("owner"))
		if list, err := w.svc.List(w.ctx, w.users["owner"], "", 10); err != nil || list.Unread != 0 {
			t.Errorf("a notification they can't see is counted: %d, %v", list.Unread, err)
		}
		filed(w.project)
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Roasting schedule")

		// Its writer's own list leads to it in Unfiled.
		w.threadComment("owner", page, thread, "Tuesday")
		w.run()
		filed(nil)
		list, err := w.svc.List(w.ctx, w.users["member"], "", 10)
		must(t, err)
		if len(list.Items) != 1 || !strings.HasPrefix(list.Items[0].URL, "/unfiled?") && !strings.Contains(list.Items[0].URL, "/unfiled?") {
			t.Errorf("the writer is told %+v", list.Items)
		}
	})
}

// A note without a title is named by its first words in what people are told.
func TestAnUntitledNoteIsNamedByItsFirstWords(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		page := w.page("member", w.project, "")
		w.push("member", "page", page, map[string]any{"body": "## Milk and *eggs*\n\nOn the way home."})
		w.threadComment("member", page, w.thread("member", page), "Right, "+w.mention("owner")+"?")
		empty := w.page("member", w.project, "")
		w.run()
		w.threadComment("member", empty, w.thread("member", empty), "And "+w.mention("owner")+"?")
		w.run()
		want(t, w.inbox("owner"), "mention: Dana mentioned you in Untitled note", "mention: Dana mentioned you in Milk and eggs")
	})
}
