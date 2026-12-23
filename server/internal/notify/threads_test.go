package notify_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// page makes a page in a project's story bible; thread pins a thread to
// it, as the first comment's author does.
func (w *world) page(role, project, title string) string {
	space := syncer.SpaceID(project, "bible")
	w.push(role, "space", space, map[string]any{"kind": "bible", "project_id": project})
	id := uuid.NewString()
	w.push(role, "page", id, map[string]any{"space_id": space, "title": title, "sort_key": "a1"})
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
		for _, part := range []string{"/projects/" + w.project + "?", "page=" + page, "thread=" + thread, "tab=bible", "ws=" + w.ws} {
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
		w.push("owner", "project", hidden, map[string]any{"name": "Hidden", "type": "novel", "sort_key": "a1"})
		page := w.page("owner", hidden, "Secret")
		thread := w.thread("owner", page)
		w.threadComment("owner", page, thread, "Ask "+w.mention("guest"))
		w.run()
		want(t, w.inbox("guest"))

		// A series' bible is never a guest's either.
		series, main := uuid.NewString(), uuid.NewString()
		w.push("owner", "series", series, map[string]any{"name": "Saga", "sort_key": "a0"})
		w.push("owner", "space", syncer.SpaceID(series, "bible"), map[string]any{"kind": "bible", "series_id": series})
		w.push("owner", "page", main, map[string]any{"space_id": syncer.SpaceID(series, "bible"), "sort_key": "a0"})
		onSeries := w.thread("owner", main)
		w.threadComment("owner", main, onSeries, "Ask "+w.mention("guest"))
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
		w.push("owner", "project", private, map[string]any{"name": "Private", "type": "novel", "sort_key": "a1"})
		secret := w.page("owner", private, "Secret plans")
		shared := w.page("owner", w.project, "The gate")
		page := w.page("owner", w.project, "Roasting schedule")
		scene, hidden := uuid.NewString(), uuid.NewString()
		w.push("owner", "section", scene, map[string]any{"project_id": w.project, "kind": "scene", "title": "The storm", "sort_key": "a0"})
		w.push("owner", "section", hidden, map[string]any{"project_id": private, "kind": "scene", "title": "The twist", "sort_key": "a0"})
		thread := w.thread("owner", page)
		w.threadComment("owner", page, thread, "**Ask** "+w.mention("guest")+" and `"+w.mention("member")+"`:\n\n"+
			"- [ ] see [Old title](/projects/"+w.project+"?tab=bible&page="+shared+")\n- [x] and [page](/projects/"+private+"?tab=bible&page="+secret+")\n\n"+
			"[section](/projects/"+w.project+"?section="+scene+") then [section](/projects/"+private+"?section="+hidden+")\n\n```\nrows: 6\n```")
		w.run()
		want(t, w.inbox("member"))
		want(t, w.inbox("guest"), "mention: Shawn mentioned you in Roasting schedule")
		list, err := w.svc.List(w.ctx, w.users["guest"], "", 10)
		must(t, err)
		if got := list.Items[0].Body; got != "Ask @Lee and @Dana: ☐ see The gate ☑ and a page The storm then a section rows: 6" {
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
