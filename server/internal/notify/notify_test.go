package notify_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/jobs"
	"github.com/locodarwin/preston/server/internal/mail"
	"github.com/locodarwin/preston/server/internal/notify"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

type outbox struct {
	mu   sync.Mutex
	sent []mail.Message
	// down makes every send fail, like an unreachable mail server.
	down bool
}

func (o *outbox) Send(_ context.Context, m mail.Message) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.down {
		return errors.New("mail server unreachable")
	}
	o.sent = append(o.sent, m)
	return nil
}

func (o *outbox) take() []mail.Message {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := o.sent
	o.sent = nil
	return out
}

type poker struct {
	mu     sync.Mutex
	poked  []string
	called int
}

func (p *poker) Notify(ids ...string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.poked = append(p.poked, ids...)
	p.called++
}

// world is a notebook with an owner, a member and a guest, a subnotebook
// shared with the guest, and notifications wired to sync.
type world struct {
	t           *testing.T
	ctx         context.Context
	st          *store.Store
	sync        *syncer.Service
	runner      *jobs.Runner
	svc         *notify.Service
	mail        *outbox
	poker       *poker
	clock       time.Time
	ws          string
	subnotebook string
	users       map[string]string
	names       map[string]string
}

const base = "https://preston.example.com"

func newWorld(t *testing.T, d *db.DB) *world {
	t.Helper()
	ctx := context.Background()
	st := store.New(d)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	w := &world{t: t, ctx: ctx, st: st, mail: &outbox{}, poker: &poker{}, ws: uuid.NewString(),
		users: map[string]string{}, names: map[string]string{}, clock: time.Now().UTC()}
	w.runner = jobs.New(st, log, func() time.Time { return w.clock })
	w.sync = syncer.New(st, log, nil)
	w.svc = notify.New(st, log, w.runner, w.mail, w.sync, w.poker, notify.Config{BaseURL: base, Email: true})
	w.sync.SetWatcher(w.svc)

	now := store.Now()
	must(t, st.CreateNotebook(ctx, sqlitedb.CreateNotebookParams{ID: w.ws, Name: "Team", Slug: "team-" + w.ws[:8], Now: now}))
	for _, role := range []string{"owner", "member", "guest"} {
		id := uuid.NewString()
		name := map[string]string{"owner": "Shawn", "member": "Dana", "guest": "Lee"}[role]
		must(t, st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: id, Email: role + "-" + id[:8] + "@example.com", Name: name, Now: now}))
		must(t, st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: w.ws, UserID: id, Role: role, Now: now}))
		w.users[role], w.names[role] = id, name
	}
	w.subnotebook = uuid.NewString()
	w.push("owner", "subnotebook", w.subnotebook, map[string]any{"name": "Home", "sort_key": "a0"})
	w.share(w.subnotebook, "guest")
	return w
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

var seq int

func (w *world) push(role, entity, id string, fields map[string]any) {
	w.t.Helper()
	w.pushAt(role, time.Now(), entity, id, fields)
}

// pushAt pushes an edit made at a given time, by its clock.
func (w *world) pushAt(role string, at time.Time, entity, id string, fields map[string]any) {
	w.t.Helper()
	raw := map[string]json.RawMessage{}
	for k, v := range fields {
		b, _ := json.Marshal(v)
		raw[k] = b
	}
	seq++
	hlc := fmt.Sprintf("%013d-%04x-%s", at.UnixMilli(), seq, role)
	res, _, err := w.sync.Push(w.ctx, w.users[role], w.ws, []syncer.Op{{OpID: uuid.NewString(), Entity: entity, ID: id, HLC: hlc, Fields: raw}})
	must(w.t, err)
	if res[0].Status != "applied" {
		w.t.Fatalf("%s %s: %s %s", role, entity, res[0].Status, res[0].Message)
	}
}

func (w *world) share(subnotebook, role string) {
	d := w.st.DB()
	q := "INSERT INTO subnotebook_people (subnotebook_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)"
	if d.Dialect == db.Postgres {
		q = "INSERT INTO subnotebook_people (subnotebook_id, user_id, role, created_at) VALUES ($1, $2, 'editor', $3)"
	}
	_, err := d.ExecContext(w.ctx, q, subnotebook, w.users[role], store.Now())
	must(w.t, err)
}

// talk is a thread on a note of the shared subnotebook, which role starts.
type talk struct{ note, id string }

func (w *world) talk(role, title string) talk {
	note := w.note(role, w.subnotebook, title)
	return talk{note: note, id: w.thread(role, note)}
}

func (w *world) comment(role string, in talk, body string) string {
	return w.threadComment(role, in.note, in.id, body)
}

func (w *world) mention(role string) string {
	return "@[" + w.names[role] + "](user:" + w.users[role] + ")"
}

// run delivers everything queued.
func (w *world) run() {
	w.t.Helper()
	if _, err := w.runner.RunDue(w.ctx); err != nil {
		w.t.Fatal(err)
	}
}

// inbox is what a user's in-app list says, newest first, as "kind: title".
func (w *world) inbox(role string) []string {
	w.t.Helper()
	page, err := w.svc.List(w.ctx, w.users[role], "", 100)
	must(w.t, err)
	out := []string{}
	for _, n := range page.Items {
		out = append(out, n.Kind+": "+n.Title)
	}
	return out
}

func want(t *testing.T, got []string, want ...string) {
	t.Helper()
	if want == nil {
		want = []string{}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got  %q\nwant %q", got, want)
	}
}

// stored counts the notifications kept for someone, whether or not the
// app lists them.
func (w *world) stored(role string) int {
	w.t.Helper()
	d := w.st.DB()
	q := "SELECT COUNT(*) FROM notifications WHERE user_id = ?"
	if d.Dialect == db.Postgres {
		q = "SELECT COUNT(*) FROM notifications WHERE user_id = $1"
	}
	var n int
	must(w.t, d.QueryRowContext(w.ctx, q, w.users[role]).Scan(&n))
	return n
}

// email is someone's address.
func (w *world) email(role string) string {
	w.t.Helper()
	u, err := w.st.GetUser(w.ctx, w.users[role])
	must(w.t, err)
	return u.Email
}

func TestCommentsAndMentions(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		in := w.talk("member", "The lighthouse")
		w.comment("member", in, "Who lives here?")
		w.run()
		w.poker.poked = nil

		// The owner answers: whoever wrote in the thread hears of it.
		w.comment("owner", in, "The keeper")
		w.run()
		want(t, w.inbox("member"), "note_comment: Shawn commented on The lighthouse")
		want(t, w.inbox("owner"))
		if !slices.Contains(w.poker.poked, w.users["member"]) {
			t.Fatal("the member's open apps were not told")
		}
		if sent := w.mail.take(); len(sent) != 0 {
			t.Fatalf("comments are in the app only by default, but emailed %v", sent)
		}

		// A mention replaces the comment notice for the person mentioned, and
		// reaches people otherwise not involved. Strangers' IDs count for
		// nothing, and nobody hears about their own comment. The comment's
		// Markdown shows as its words, in the app and the email alike.
		stranger := "@[Eve](user:" + uuid.NewString() + ")"
		c := w.comment("guest", in, "**Ask** "+w.mention("owner")+" and "+w.mention("member")+", not "+stranger+". "+w.mention("guest"))
		w.run()
		want(t, w.inbox("owner"), "mention: Lee mentioned you in The lighthouse")
		want(t, w.inbox("member"), "mention: Lee mentioned you in The lighthouse", "note_comment: Shawn commented on The lighthouse")
		want(t, w.inbox("guest"))
		page, _ := w.svc.List(w.ctx, w.users["owner"], "", 1)
		if body := page.Items[0].Body; body != "Ask @Shawn and @Dana, not @Eve. @Lee" {
			t.Fatalf("excerpt = %q", body)
		}

		// Mentions are emailed by default.
		sent := w.mail.take()
		if len(sent) != 2 {
			t.Fatalf("emailed %d messages, want 2", len(sent))
		}
		m := sent[0]
		if m.Subject != "Lee mentioned you in The lighthouse" ||
			!strings.Contains(m.Text, "> Ask @Shawn and @Dana") ||
			!strings.Contains(m.Text, "Open Team: "+base+"/subnotebooks/"+w.subnotebook+"?note="+in.note+"&thread="+in.id+"&ws="+w.ws+"&n=") ||
			!strings.Contains(m.Text, base+"/settings/notifications") {
			t.Fatalf("email:\n%s\n%s", m.Subject, m.Text)
		}
		// Each is emailed once.
		w.clock = w.clock.Add(time.Hour)
		w.run()
		if again := w.mail.take(); len(again) != 0 {
			t.Fatalf("emailed again: %v", again)
		}

		// Editing a comment mentions only who is new in it.
		w.push("guest", "note_comment", c, map[string]any{"body": "Ask " + w.mention("owner") + " and " + w.mention("member") + ", fixed"})
		w.run()
		if got := w.inbox("owner"); len(got) != 1 {
			t.Fatalf("an edit re-mentioned: %q", got)
		}
		w.push("guest", "note_comment", c, map[string]any{"body": w.mention("owner") + " only"})
		w.push("guest", "note_comment", c, map[string]any{"body": w.mention("owner") + " " + w.mention("member")})
		w.run()
		if got := w.inbox("member"); len(got) != 3 || !strings.HasPrefix(got[0], "mention:") {
			t.Fatalf("a mention added back by an edit: %q", got)
		}
	})
}

func TestPreferences(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		p, _, err := w.svc.Prefs(w.ctx, w.users["member"])
		must(t, err)
		if p.Kinds[notify.Mention] != (notify.Channels{App: true, Email: true}) || p.Kinds[notify.NoteComment] != (notify.Channels{App: true}) {
			t.Fatalf("defaults = %+v", p)
		}
		// Mentions cannot leave the app; comments can, and email instead.
		p, _, err = w.svc.SavePrefs(w.ctx, w.users["member"], notify.Prefs{
			Kinds: map[notify.Kind]notify.Channels{
				notify.Mention:     {App: false, Email: false},
				notify.NoteComment: {App: false, Email: true},
			},
		})
		must(t, err)
		if p.Kinds[notify.Mention] != (notify.Channels{App: true}) || p.Kinds[notify.NoteComment] != (notify.Channels{Email: true}) ||
			p.Kinds[notify.InviteAccepted] != (notify.Channels{App: true, Email: true}) {
			t.Fatalf("saved = %+v", p)
		}
		if _, _, err := w.svc.SavePrefs(w.ctx, w.users["member"], notify.Prefs{Kinds: map[notify.Kind]notify.Channels{"weather": {}}}); err == nil {
			t.Fatal("an unknown kind was accepted")
		}
		// Other settings survive.
		u, err := accounts.UpdateSettings(w.ctx, w.st, w.users["member"], func(s accounts.Settings) error {
			s["timezone"] = json.RawMessage(`"Europe/Berlin"`)
			return nil
		})
		must(t, err)
		if !notify.PrefsOf(u).Kinds[notify.NoteComment].Email || accounts.Timezone(u) != "Europe/Berlin" {
			t.Fatalf("settings = %s", u.Settings)
		}

		in := w.talk("member", "The gate")
		w.comment("member", in, "Rusty")
		w.comment("owner", in, "Done?")
		w.run()
		want(t, w.inbox("member"))
		sent := w.mail.take()
		if len(sent) != 1 || sent[0].Subject != "Shawn commented on The gate" {
			t.Fatalf("emailed %v", sent)
		}
		// Off everywhere means no row at all.
		_, _, err = w.svc.SavePrefs(w.ctx, w.users["member"], notify.Prefs{Kinds: map[notify.Kind]notify.Channels{notify.NoteComment: {}}})
		must(t, err)
		rows := w.stored("member")
		w.comment("owner", in, "Hello?")
		w.run()
		if w.stored("member") != rows || len(w.mail.take()) != 0 {
			t.Fatal("a notification turned off everywhere was delivered")
		}
	})
}

func TestListAndRead(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		in := w.talk("member", "The trip")
		w.comment("member", in, "Where to?")
		for i := range 5 {
			w.comment("owner", in, fmt.Sprintf("Note %d", i))
			w.run()
			w.clock = w.clock.Add(time.Second)
		}
		member := w.users["member"]
		var bodies []string
		cursor := ""
		for {
			page, err := w.svc.List(w.ctx, member, cursor, 2)
			must(t, err)
			if page.Unread != 5 {
				t.Fatalf("unread = %d", page.Unread)
			}
			for _, n := range page.Items {
				bodies = append(bodies, n.Body)
			}
			if page.Next == "" {
				break
			}
			cursor = page.Next
		}
		want(t, bodies, "Note 4", "Note 3", "Note 2", "Note 1", "Note 0")

		page, _ := w.svc.List(w.ctx, member, "", 10)
		if err := w.svc.MarkRead(w.ctx, w.users["owner"], page.Items[0].ID); err == nil {
			t.Fatal("someone else marked a notification read")
		}
		must(t, w.svc.MarkRead(w.ctx, member, page.Items[0].ID))
		page, _ = w.svc.List(w.ctx, member, "", 10)
		if page.Unread != 4 || !page.Items[0].ReadAt.Valid || page.Items[1].ReadAt.Valid {
			t.Fatalf("after one read: unread %d", page.Unread)
		}
		// "Mark all read" covers what the user has seen, not one that
		// arrived since.
		seen := page.Items[0].ID
		w.comment("owner", in, "Note 5")
		w.run()
		must(t, w.svc.MarkAllRead(w.ctx, member, seen))
		if page, _ = w.svc.List(w.ctx, member, "", 10); page.Unread != 1 || page.Items[0].Body != "Note 5" || page.Items[0].ReadAt.Valid {
			t.Fatalf("after all read: unread %d, newest %q", page.Unread, page.Items[0].Body)
		}
		if err := w.svc.MarkAllRead(w.ctx, w.users["owner"], page.Items[0].ID); err == nil {
			t.Fatal("someone else's cursor marked notifications read")
		}
		must(t, w.svc.MarkAllRead(w.ctx, member, page.Items[0].ID))
		if page, _ = w.svc.List(w.ctx, member, "", 10); page.Unread != 0 {
			t.Fatalf("after all read: unread %d", page.Unread)
		}
		if _, err := w.svc.List(w.ctx, w.users["owner"], page.Items[0].ID, 10); err == nil {
			t.Fatal("someone else's cursor was accepted")
		}
	})
}

func TestClear(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		in := w.talk("member", "The trip")
		w.comment("member", in, "Where to?")
		for i := range 4 {
			w.comment("owner", in, fmt.Sprintf("Note %d", i))
			w.run()
			w.clock = w.clock.Add(time.Second)
		}
		member, owner := w.users["member"], w.users["owner"]
		page, _ := w.svc.List(w.ctx, member, "", 10)
		want(t, []string{page.Items[0].Body, page.Items[3].Body}, "Note 3", "Note 0")

		// Someone else's stays, asked for directly or through their cursor.
		must(t, w.svc.Clear(w.ctx, owner, page.Items[0].ID))
		if err := w.svc.ClearAll(w.ctx, owner, page.Items[0].ID); err == nil {
			t.Fatal("someone else's cursor cleared notifications")
		}
		if page, _ = w.svc.List(w.ctx, member, "", 10); len(page.Items) != 4 {
			t.Fatalf("after someone else tried: %d", len(page.Items))
		}

		// One goes, and takes its place in the count; asking again does nothing.
		must(t, w.svc.Clear(w.ctx, member, page.Items[1].ID))
		must(t, w.svc.Clear(w.ctx, member, page.Items[1].ID))
		if page, _ = w.svc.List(w.ctx, member, "", 10); len(page.Items) != 3 || page.Unread != 3 {
			t.Fatalf("after one: %d, unread %d", len(page.Items), page.Unread)
		}

		// Clear all covers what the user has seen, not one that arrived since.
		seen := page.Items[0].ID
		w.comment("owner", in, "Note 4")
		w.run()
		must(t, w.svc.ClearAll(w.ctx, member, seen))
		page, _ = w.svc.List(w.ctx, member, "", 10)
		if len(page.Items) != 1 || page.Items[0].Body != "Note 4" || page.Unread != 1 {
			t.Fatalf("after all: %d, unread %d", len(page.Items), page.Unread)
		}
		if err := w.svc.ClearAll(w.ctx, member, seen); err == nil {
			t.Fatal("a cursor already gone was accepted")
		}
	})
}

// Access lost after a notification was made hides it and stops its
// delivery: nobody hears about what they can no longer see.
func TestLostAccess(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		in := w.talk("owner", "The porch")
		w.mail.down = true
		w.comment("owner", in, "Ready, "+w.mention("guest")+" and "+w.mention("member")+"?")
		w.run()
		want(t, w.inbox("guest"), "mention: Shawn mentioned you in The porch")
		want(t, w.inbox("member"), "mention: Shawn mentioned you in The porch")

		// The guest loses the subnotebook and Dana leaves the notebook before
		// the mail server comes back.
		q := "DELETE FROM subnotebook_people WHERE subnotebook_id = ? AND user_id = ?"
		if d.Dialect == db.Postgres {
			q = "DELETE FROM subnotebook_people WHERE subnotebook_id = $1 AND user_id = $2"
		}
		_, err := d.ExecContext(w.ctx, q, w.subnotebook, w.users["guest"])
		must(t, err)
		must(t, w.st.DeleteMembership(w.ctx, sqlitedb.DeleteMembershipParams{NotebookID: w.ws, UserID: w.users["member"]}))
		w.mail.down = false
		w.clock = w.clock.Add(time.Hour)
		w.run()
		if sent := w.mail.take(); len(sent) != 0 {
			t.Fatalf("emailed after access was lost: %v", sent)
		}
		for _, role := range []string{"guest", "member"} {
			want(t, w.inbox(role))
			if page, err := w.svc.List(w.ctx, w.users[role], "", 10); err != nil || page.Unread != 0 {
				t.Fatalf("%s still counts %d unread (%v)", role, page.Unread, err)
			}
		}

		// Shared again, the guest sees it again.
		w.share(w.subnotebook, "guest")
		want(t, w.inbox("guest"), "mention: Shawn mentioned you in The porch")
	})
}

func TestRemovedThings(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		mention := "mention: Shawn mentioned you in The porch"
		in := w.talk("owner", "The porch")
		w.mail.down = true
		w.comment("owner", in, "Ready, "+w.mention("member")+"?")
		w.run()
		want(t, w.inbox("member"), mention)

		hidden := func(gone bool) {
			t.Helper()
			page, err := w.svc.List(w.ctx, w.users["member"], "", 10)
			must(t, err)
			n := page.Unread
			if gone {
				want(t, w.inbox("member"))
				if n != 0 {
					t.Fatalf("still counts %d unread", n)
				}
				return
			}
			want(t, w.inbox("member"), mention)
			if n != 1 {
				t.Fatalf("counts %d unread, want 1", n)
			}
		}
		// Someone holding one hears of it, so their count changes at once.
		poked := func() {
			t.Helper()
			w.poker.mu.Lock()
			w.poker.poked = nil
			w.poker.mu.Unlock()
			w.run()
			w.poker.mu.Lock()
			defer w.poker.mu.Unlock()
			if !slices.Contains(w.poker.poked, w.users["member"]) {
				t.Fatalf("not told: %v", w.poker.poked)
			}
		}
		hidden(false)

		// Each thing it depends on, removed and then restored.
		for _, gone := range []struct{ entity, id string }{{"subnotebook", w.subnotebook}, {"note", in.note}} {
			w.push("owner", gone.entity, gone.id, map[string]any{"deleted_at": store.Now().Format(time.RFC3339Nano)})
			poked()
			hidden(true)
			w.push("owner", gone.entity, gone.id, map[string]any{"deleted_at": nil})
			poked()
			hidden(false)
		}

		must(t, w.st.DeleteNotebook(w.ctx, sqlitedb.DeleteNotebookParams{ID: w.ws, Now: store.NullNow()}))
		hidden(true)
	})
}

func TestInviteAccepted(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		w.svc.InviteAccepted(w.ctx, w.ws, "", w.users["owner"], w.users["member"])
		w.run()
		want(t, w.inbox("owner"), "invite_accepted: Dana joined Team")
		sent := w.mail.take()
		if len(sent) != 1 || sent[0].Subject != "Dana joined Team" || !strings.Contains(sent[0].Text, "Open Team: "+base+"/?ws="+w.ws) {
			t.Fatalf("emailed %v", sent)
		}
		// An inviter who has left hears nothing.
		must(t, w.st.DeleteMembership(w.ctx, sqlitedb.DeleteMembershipParams{NotebookID: w.ws, UserID: w.users["guest"]}))
		w.svc.InviteAccepted(w.ctx, w.ws, "", w.users["guest"], w.users["member"])
		w.run()
		if w.stored("guest") != 0 {
			t.Fatal("a former member was notified")
		}
		if sent := w.mail.take(); len(sent) != 0 {
			t.Fatalf("a former member was emailed %q", sent[0].Subject)
		}
	})
}

func TestTestEmail(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		must(t, w.svc.SendTestEmail(w.ctx, w.users["member"]))
		sent := w.mail.take()
		if len(sent) != 1 || !strings.HasPrefix(sent[0].To, "member-") || sent[0].Subject != "Preston test email" {
			t.Fatalf("sent %v", sent)
		}
	})
}

func TestExcerptAndMentions(t *testing.T) {
	if got := notify.Mentions("@[A](user:1) @[B](user:2) @[A again](user:1) @[x](user:) [y](user:3)"); !slices.Equal(got, []string{"1", "2"}) {
		t.Fatalf("Mentions = %v", got)
	}
	if got := notify.Excerpt("one\n\n  two   three", 100); got != "one two three" {
		t.Fatalf("Excerpt = %q", got)
	}
	if got := notify.Excerpt("See [Paint the shed](/?place=abc) and @[Ana](user:1)", 100); got != "See Paint the shed and @Ana" {
		t.Fatalf("Excerpt with a path that is no note = %q", got)
	}
	// Excerpt alone names no note: who may see a title is for the service.
	ref := "[The shed](/subnotebooks/0192f0a0-0000-7000-8000-000000000003?note=0192f0a0-0000-7000-8000-000000000001) and [note](/subnotebooks/0192f0a0-0000-7000-8000-000000000004?note=0192f0a0-0000-7000-8000-000000000002#soil)"
	if got := notify.Excerpt(ref, 100); got != "a note and a note" {
		t.Fatalf("Excerpt with references = %q", got)
	}
	if got := notify.Excerpt("Read [this](https://example.com) now", 100); got != "Read this (https://example.com) now" {
		t.Fatalf("Excerpt with an outside link = %q", got)
	}
	if got := notify.Excerpt("See [https://example.com/a](https://example.com/a).", 100); got != "See https://example.com/a." {
		t.Fatalf("Excerpt with an address as its own words = %q", got)
	}
}

// A comment is Markdown: a notification shows its words, never its marks.
func TestExcerptOfMarkdown(t *testing.T) {
	for _, c := range []struct{ body, want string }{
		// Plain comments from before read as they did.
		{"Checked the beds.\nTwo need soil.", "Checked the beds. Two need soil."},
		{"2 * 3 * 4 and snake_case_name", "2 * 3 * 4 and snake_case_name"},
		{"## Plan\n\nShip it", "Plan Ship it"},
		{"**Bold**, *italic*, _also_, ~~gone~~ and `code`", "Bold, italic, also, gone and code"},
		{"- one\n- two", "• one • two"},
		{"1. one\n2. two", "1. one 2. two"},
		{"- [ ] water\n- [x] weed", "☐ water ☑ weed"},
		{"> said so\n> twice", "said so twice"},
		{"```js\nlet a = 1 * 2\n```\nafter", "let a = 1 * 2 after"},
		{"one  \ntwo\n\n&nbsp;\n\nthree", "one two three"},
		{"a \\* b, 1 &lt; 2 &amp;&amp; \\[x\\]", "a * b, 1 < 2 && [x]"},
		{"Above\n\n---\n\nbelow", "Above below"},
		{"- [ ] ask @[Ana](user:1) about [Beds](/?place=abc)", "☐ ask @Ana about Beds"},
		// An image says it is one, with its words.
		{"See ![the beds](/api/v1/notebooks/w/attachments/a/file) and ![](/api/v1/notebooks/w/attachments/b/file)", "See (image: the beds) and (image)"},
		{"![x](https://example.com/a.png) [y](https://example.com)", "(image: x) y (https://example.com)"},
		{"![b](/api/v1/notebooks/w/attachments/a/file)<!-- preston:image 40 center --> here", "(image: b) here"},
		{"![b](/api/v1/notebooks/w/attachments/a/file)<!-- preston:image 40 --> here", "(image: b) here"},
		{"![b](/api/v1/notebooks/w/attachments/a/file)<!-- preston:image auto left --> here", "(image: b) here"},
		{"Text <!-- preston:image 40 center --> here", "Text <!-- preston:image 40 center --> here"},
	} {
		if got := notify.Excerpt(c.body, 200); got != c.want {
			t.Errorf("Excerpt(%q) = %q, want %q", c.body, got, c.want)
		}
	}
}

// A reference shows its title only to those who may see what it refers to,
// and as it is now, whatever words the comment stored.
func TestExcerptTitlesFollowWhoSees(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		in := w.talk("member", "The porch")
		w.comment("member", in, "What do we know?")
		w.comment("guest", in, "Little")
		shared := w.note("member", w.subnotebook, "The gate")
		private := uuid.NewString()
		w.push("owner", "subnotebook", private, map[string]any{"name": "Private", "sort_key": "a1"})
		secret := w.note("owner", private, "Secret plans")
		gone := uuid.NewString()
		w.run()
		w.mail.take()

		at := func(subnotebook, note string) string { return "/subnotebooks/" + subnotebook + "?note=" + note }
		w.comment("owner", in, "See [Old title]("+at(w.subnotebook, shared)+"), [note]("+at(private, secret)+") and [Secret plans](/subnotebooks/0192f0a0-0000-7000-8000-000000000004?note="+gone+")")
		w.run()
		bodies := func(role string) []string {
			page, err := w.svc.List(w.ctx, w.users[role], "", 100)
			must(t, err)
			var out []string
			for _, n := range page.Items {
				if n.Kind == string(notify.NoteComment) && n.ActorID.String == w.users["owner"] {
					out = append(out, n.Body)
				}
			}
			return out
		}
		if got := bodies("member"); !slices.Equal(got, []string{"See The gate, Secret plans and a note"}) {
			t.Fatalf("member's = %q", got)
		}
		if got := bodies("guest"); !slices.Equal(got, []string{"See The gate, a note and a note"}) {
			t.Fatalf("guest's = %q", got)
		}
	})
}

// A mention written inside code is words: it tells nobody.
func TestMentionsInCodeTellNobody(t *testing.T) {
	for _, c := range []struct {
		body string
		want []string
	}{
		{"@[A](user:1) and `@[B](user:2)` and ``@[C](user:3) ` x``", []string{"1"}},
		{"```\n@[A](user:1)\n```\n@[B](user:2)", []string{"2"}},
		{"````\n```\n@[A](user:1)\n````\n@[B](user:2)", []string{"2"}},
		{"> ```\n> @[A](user:1)\n> ```", nil},
		{"\\`@[A](user:1)\\`", []string{"1"}},
		{"`unclosed @[A](user:1)", []string{"1"}},
	} {
		if got := notify.MarkdownMentions(c.body); !slices.Equal(got, c.want) {
			t.Errorf("MarkdownMentions(%q) = %v, want %v", c.body, got, c.want)
		}
	}
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		in := w.talk("owner", "The porch")
		w.run()
		w.comment("guest", in, "Try `"+w.mention("member")+"` or\n```\n"+w.mention("member")+"\n```")
		w.run()
		for _, n := range w.inbox("member") {
			if strings.HasPrefix(n, "mention:") {
				t.Fatalf("a mention in code told them: %q", w.inbox("member"))
			}
		}
	})
}

func TestExcerptCutsLongComments(t *testing.T) {
	if got := notify.Excerpt("abcdefghij", 5); got != "abcd…" {
		t.Fatalf("Excerpt cut = %q", got)
	}
}

func TestNewDeviceSignIn(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		u, err := w.st.GetUser(w.ctx, w.users["member"])
		must(t, err)
		// Even with every notification turned off, security mail goes out.
		_, err = accounts.UpdateSettings(w.ctx, w.st, u.ID, func(s accounts.Settings) error {
			s["notifications"] = json.RawMessage(`{"kinds":{"mention":{"app":false,"email":false}}}`)
			return nil
		})
		must(t, err)
		w.svc.NewDeviceSignIn(w.ctx, u, accounts.SecurityEvent{
			Kind: accounts.EventSignIn, NewDevice: true, Ip: "198.51.100.7", CreatedAt: store.Now(),
			UserAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
		})
		w.run()
		sent := w.mail.take()
		if len(sent) != 1 || sent[0].To != u.Email || sent[0].Subject != "Preston: new sign-in on Firefox on Linux" ||
			!strings.Contains(sent[0].Text, "198.51.100.7") || !strings.Contains(sent[0].Text, base+"/settings/security") {
			t.Fatalf("emailed %+v", sent)
		}
		if w.stored("member") != 0 {
			t.Fatal("a new device made an in-app notification")
		}
	})
}

func TestDeviceName(t *testing.T) {
	for ua, want := range map[string]string{
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36":               "Chrome on Windows",
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/604.1": "Safari on iPhone",
		"Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0":                 "Edge on Windows",
		"curl/8.0": "an unknown device",
	} {
		if got := notify.DeviceName(ua); got != want {
			t.Errorf("DeviceName(%q) = %q, want %q", ua, got, want)
		}
	}
}
