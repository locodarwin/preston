package notify_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/jobs"
	"github.com/locodarwin/preston/server/internal/notify"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// level sets how much a notebook may tell someone, leaving their other
// notebooks' choices as they were.
func (w *world) level(role, notebookID, level string) {
	w.t.Helper()
	p, _, err := w.svc.Prefs(w.ctx, w.users[role])
	must(w.t, err)
	if level == notify.NotebookEverything {
		delete(p.Notebooks, notebookID)
	} else {
		p.Notebooks[notebookID] = level
	}
	saved, _, err := w.svc.SavePrefs(w.ctx, w.users[role], notify.Prefs{Notebooks: p.Notebooks})
	must(w.t, err)
	if saved.Level(notebookID) != level {
		w.t.Fatalf("saved %v, want %s for %s", saved.Notebooks, level, notebookID)
	}
}

// kinds sets someone's channels for some kinds.
func (w *world) kinds(role string, kinds map[notify.Kind]notify.Channels) {
	w.t.Helper()
	_, _, err := w.svc.SavePrefs(w.ctx, w.users[role], notify.Prefs{Kinds: kinds})
	must(w.t, err)
}

// notebook makes another notebook with the given people of the world in
// it, each in the same role as in the world's.
func (w *world) notebook(name string, roles ...string) string {
	w.t.Helper()
	id := uuid.NewString()
	must(w.t, w.st.CreateNotebook(w.ctx, sqlitedb.CreateNotebookParams{ID: id, Name: name, Slug: strings.ToLower(name) + "-" + id[:8], Now: store.Now()}))
	for _, role := range roles {
		must(w.t, w.st.CreateMembership(w.ctx, sqlitedb.CreateMembershipParams{NotebookID: id, UserID: w.users[role], Role: role, Now: store.Now()}))
	}
	return id
}

// subjects are the subjects of the email sent to the member since last asked.
func subjects(w *world) []string {
	w.t.Helper()
	to := w.email("member")
	var out []string
	for _, m := range w.mail.take() {
		if m.To == to {
			out = append(out, m.Subject)
		}
	}
	return out
}

func TestNotebookLevels(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		// Comments in the app and by email; mentions in the app alone;
		// invitations by email alone.
		w.kinds("member", map[notify.Kind]notify.Channels{
			notify.NoteComment:    {App: true, Email: true},
			notify.Mention:        {App: true},
			notify.InviteAccepted: {Email: true},
		})
		in := w.talk("member", "The gate")
		w.comment("member", in, "Rusty")
		w.run()

		// Everything: as the kinds say.
		w.comment("owner", in, "One")
		w.svc.InviteAccepted(w.ctx, w.ws, "", w.users["member"], w.users["guest"])
		w.run()
		want(t, w.inbox("member"), "note_comment: Shawn commented on The gate")
		got := subjects(w)
		slices.Sort(got)
		want(t, got, "Lee joined Team", "Shawn commented on The gate")

		// In the app only: everything that would have reached them is in the
		// list, the invitation too, and nothing goes by email.
		w.level("member", w.ws, notify.NotebookApp)
		w.comment("owner", in, "Two")
		w.run()
		w.clock = w.clock.Add(time.Second)
		w.svc.InviteAccepted(w.ctx, w.ws, "", w.users["member"], w.users["guest"])
		w.run()
		want(t, w.inbox("member"), "invite_accepted: Lee joined Team", "note_comment: Shawn commented on The gate",
			"note_comment: Shawn commented on The gate")
		want(t, subjects(w))
		// A kind turned off everywhere stays off.
		w.kinds("member", map[notify.Kind]notify.Channels{notify.InviteAccepted: {}})
		w.svc.InviteAccepted(w.ctx, w.ws, "", w.users["member"], w.users["guest"])
		w.run()
		if got := w.inbox("member"); len(got) != 3 {
			t.Fatalf("a kind turned off reached the list: %q", got)
		}
		w.kinds("member", map[notify.Kind]notify.Channels{notify.InviteAccepted: {Email: true}})

		// Nothing: no row and no email, for any kind.
		w.level("member", w.ws, notify.NotebookOff)
		rows := w.stored("member")
		w.comment("owner", in, "Three, "+w.mention("member")+" and "+w.mention("guest"))
		w.svc.InviteAccepted(w.ctx, w.ws, "", w.users["member"], w.users["guest"])
		w.run()
		if got := w.stored("member"); got != rows {
			t.Fatalf("a notebook set to nothing made %d notifications: %q", got-rows, w.inbox("member"))
		}
		want(t, subjects(w))
		// Others in it hear as before.
		want(t, w.inbox("guest"), "mention: Shawn mentioned you in The gate")

		// But security email comes, which no setting touches.
		u, err := w.st.GetUser(w.ctx, w.users["member"])
		must(t, err)
		w.svc.NewDeviceSignIn(w.ctx, u, accounts.SecurityEvent{Kind: accounts.EventSignIn, NewDevice: true, Ip: "198.51.100.7", CreatedAt: store.Now()})
		w.run()
		if got := subjects(w); len(got) != 1 || !strings.HasPrefix(got[0], "Preston: new sign-in") {
			t.Fatalf("security email = %q", got)
		}

		// Set to nothing after a notification was made, its email waiting on
		// a mail server that is down is never sent.
		w.level("member", w.ws, notify.NotebookEverything)
		w.mail.down = true
		w.comment("owner", in, "Four")
		w.run()
		want(t, w.inbox("member")[:1], "note_comment: Shawn commented on The gate")
		w.level("member", w.ws, notify.NotebookOff)
		w.mail.down = false
		w.clock = w.clock.Add(jobs.Backoff(1) + time.Second)
		w.run()
		want(t, subjects(w))
	})
}

func TestSavingNotebookChoices(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		member := w.users["member"]
		other := w.notebook("Other", "member")
		gone := w.notebook("Gone", "member")
		p, _, err := w.svc.SavePrefs(w.ctx, member, notify.Prefs{Notebooks: map[string]string{
			w.ws: notify.NotebookApp, other: notify.NotebookOff, gone: notify.NotebookOff, uuid.NewString(): notify.NotebookOff,
		}})
		must(t, err)
		if len(p.Notebooks) != 3 || p.Level(w.ws) != notify.NotebookApp || p.Level(other) != notify.NotebookOff || p.Level(gone) != notify.NotebookOff {
			t.Fatalf("saved %v", p.Notebooks)
		}
		// Everything is no entry, and any other word is refused.
		for _, bad := range []string{notify.NotebookEverything, "quiet", ""} {
			if _, _, err := w.svc.SavePrefs(w.ctx, member, notify.Prefs{Notebooks: map[string]string{w.ws: bad}}); err == nil {
				t.Fatalf("%q was accepted", bad)
			}
		}
		// A save without them leaves them be.
		p, _, err = w.svc.SavePrefs(w.ctx, member, notify.Prefs{})
		must(t, err)
		if len(p.Notebooks) != 3 {
			t.Fatalf("a save without notebooks changed them: %v", p.Notebooks)
		}
		// Left, a notebook's choice goes at the next save of them.
		must(t, w.st.DeleteMembership(w.ctx, sqlitedb.DeleteMembershipParams{NotebookID: gone, UserID: member}))
		p, _, err = w.svc.SavePrefs(w.ctx, member, notify.Prefs{Notebooks: p.Notebooks})
		must(t, err)
		if len(p.Notebooks) != 2 || p.Level(gone) != notify.NotebookEverything {
			t.Fatalf("kept a notebook left: %v", p.Notebooks)
		}
		// An empty set puts every notebook back to Everything.
		p, _, err = w.svc.SavePrefs(w.ctx, member, notify.Prefs{Notebooks: map[string]string{}})
		must(t, err)
		if len(p.Notebooks) != 0 || p.Level(w.ws) != notify.NotebookEverything {
			t.Fatalf("after clearing: %v", p.Notebooks)
		}
	})
}

func TestNotebookChoicesFromOldSettings(t *testing.T) {
	for name, stored := range map[string]string{
		"none":       `{"kinds":{"note_comment":{"app":true,"email":true}}}`,
		"unknown":    `{"notebooks":{"a":"loud","b":"everything","c":"off"}}`,
		"wrong type": `{"notebooks":["a"]}`,
	} {
		u := store.User{Settings: `{"notifications":` + stored + `}`}
		p := notify.PrefsOf(u)
		if p.Notebooks == nil {
			t.Fatalf("%s: a nil map, which answers null", name)
		}
		for _, ws := range []string{"a", "b", "x"} {
			if p.Level(ws) != notify.NotebookEverything {
				t.Fatalf("%s: %s is %s", name, ws, p.Level(ws))
			}
		}
		if name == "unknown" && p.Level("c") != notify.NotebookOff {
			t.Fatalf("%s: lost a choice: %v", name, p.Notebooks)
		}
		if name == "none" && !p.Kinds[notify.NoteComment].Email {
			t.Fatalf("%s: lost the rest: %+v", name, p)
		}
		raw, _ := json.Marshal(p)
		if !strings.Contains(string(raw), `"notebooks":{`) {
			t.Fatalf("%s: answers %s", name, raw)
		}
	}
}
