package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
)

// socket is a browser's sync socket, past its hello.
func socket(t *testing.T, ctx context.Context, s *testServer, c *client) *websocket.Conn {
	t.Helper()
	header := http.Header{"Origin": {c.origin}}
	for _, ck := range c.http.Jar.Cookies(mustURL(s.URL)) {
		header.Add("Cookie", ck.Name+"="+ck.Value)
	}
	sock, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.URL, "http")+"/api/v1/sync/ws", &websocket.DialOptions{HTTPHeader: header})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sock.CloseNow() })
	if m := readSocket(t, ctx, sock); m["type"] != "hello" {
		t.Fatalf("first message = %v", m)
	}
	return sock
}

func readSocket(t *testing.T, ctx context.Context, sock *websocket.Conn) map[string]any {
	t.Helper()
	_, raw, err := sock.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	return m
}

// sayPresence sends one Yjs client's awareness state (small numbers and
// a short state, so each length is one byte).
func sayPresence(t *testing.T, ctx context.Context, sock *websocket.Conn, ws, doc string, clientID, clock byte, state string) {
	t.Helper()
	update := append([]byte{1, clientID, clock, byte(len(state))}, state...)
	raw, _ := json.Marshal(map[string]string{"type": "presence", "library": ws, "doc": doc, "update": base64.StdEncoding.EncodeToString(update)})
	if err := sock.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatal(err)
	}
}

// A guest's device that keeps a section open and says nothing more hears
// nobody in it once its project is no longer shared with them: that puts the
// device out of its documents, as any other change of access does.
func TestAGuestHearsNobodyInASectionNoLongerShared(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		guest := w.s.join(t, w.owner, w.ws, "gus@example.com", "Gus", "guest")
		project := w.owner.project(w.ws, "Shared")
		share := "/libraries/" + w.ws + "/projects/" + project + "/guests/" + guest.userID()
		if resp, _ := w.owner.do("PUT", share, nil); resp.StatusCode != 204 {
			t.Fatalf("share = %d", resp.StatusCode)
		}
		doc := "section:" + w.owner.section(w.ws, project, "Plan")

		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		mine, theirs := socket(t, ctx, w.s, w.owner), socket(t, ctx, w.s, guest)
		sayPresence(t, ctx, mine, w.ws, doc, 1, 1, `{}`)
		sayPresence(t, ctx, theirs, w.ws, doc, 2, 1, `{}`)
		// Each hears the other.
		if m := readSocket(t, ctx, theirs); m["type"] != "presence" {
			t.Fatalf("guest heard %v", m)
		}
		if m := readSocket(t, ctx, mine); m["type"] != "presence" {
			t.Fatalf("owner heard %v", m)
		}

		if resp, _ := w.owner.do("DELETE", share, nil); resp.StatusCode != 204 {
			t.Fatalf("unshare = %d", resp.StatusCode)
		}
		// The owner hears the guest's device leave the section.
		gone, done := context.WithTimeout(ctx, 3*time.Second)
		defer done()
		for {
			_, raw, err := mine.Read(gone)
			if err != nil {
				t.Fatalf("the owner never heard the guest leave the section: %v", err)
			}
			if strings.Contains(string(raw), `"presence"`) {
				break
			}
		}
		sayPresence(t, ctx, mine, w.ws, doc, 1, 2, `{"cursor":{"anchor":4}}`)
		// The guest's device is told to load afresh, and hears no more of
		// the owner's cursor.
		quiet, stop := context.WithTimeout(ctx, 500*time.Millisecond)
		defer stop()
		reset := false
		for {
			_, raw, err := theirs.Read(quiet)
			if errors.Is(quiet.Err(), context.DeadlineExceeded) {
				break
			}
			if err != nil {
				t.Fatal(err)
			}
			var m map[string]any
			_ = json.Unmarshal(raw, &m)
			switch m["type"] {
			case "presence":
				t.Fatalf("the guest still hears who is in the section: %s", raw)
			case "reset":
				reset = true
			}
		}
		if !reset {
			t.Error("the guest's device was not told its access changed")
		}
	})
}

// presenceIn waits for the next presence message of a book's room that has a
// word in it, failing at the end of a few seconds.
func presenceIn(t *testing.T, ctx context.Context, sock *websocket.Conn, word string) {
	t.Helper()
	ctx, stop := context.WithTimeout(ctx, 3*time.Second)
	defer stop()
	for {
		_, raw, err := sock.Read(ctx)
		if err != nil {
			t.Fatalf("never heard %q: %v", word, err)
		}
		var m struct{ Type, Update string }
		_ = json.Unmarshal(raw, &m)
		update, _ := base64.StdEncoding.DecodeString(m.Update)
		if m.Type == "presence" && strings.Contains(string(update), word) {
			return
		}
	}
}

// quiet fails the test if a device hears of anyone in a room for a while.
func quiet(t *testing.T, ctx context.Context, sock *websocket.Conn) {
	t.Helper()
	ctx, stop := context.WithTimeout(ctx, 400*time.Millisecond)
	defer stop()
	for {
		_, raw, err := sock.Read(ctx)
		if err != nil {
			return
		}
		if strings.Contains(string(raw), `"presence"`) {
			t.Fatalf("still hears %s", raw)
		}
	}
}

// The room of a whole book: a guest is in those of the projects they see,
// for as long as they see them, and nobody is in that of a project in the
// trash.
func TestWhoIsInABooksRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		guest := w.s.join(t, w.owner, w.ws, "gus@example.com", "Gus", "guest")
		dana := w.s.join(t, w.owner, w.ws, "dana@example.com", "Dana", "member")
		base := "/libraries/" + w.ws + "/projects/"
		project, hidden := w.owner.project(w.ws, "Shared"), w.owner.project(w.ws, "Hidden")
		share := base + project + "/guests/" + guest.userID()
		if resp, _ := w.owner.do("PUT", share, nil); resp.StatusCode != 204 {
			t.Fatalf("share = %d", resp.StatusCode)
		}
		here, elsewhere := w.owner.section(w.ws, project, "One"), w.owner.section(w.ws, hidden, "Two")
		at := func(section string) string { return `{"book":{"sectionId":"` + section + `"}}` }

		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		mine := socket(t, ctx, w.s, w.owner)
		sayPresence(t, ctx, mine, w.ws, "project:"+project, 1, 1, at(here))
		sayPresence(t, ctx, mine, w.ws, "project:"+hidden, 2, 1, at(elsewhere))

		// Of the other project the guest hears nothing, nor is heard.
		outside := socket(t, ctx, w.s, guest)
		sayPresence(t, ctx, outside, w.ws, "project:"+hidden, 3, 1, `{}`)
		quiet(t, ctx, outside)

		theirs := socket(t, ctx, w.s, guest)
		sayPresence(t, ctx, theirs, w.ws, "project:"+project, 4, 1, at(here))
		presenceIn(t, ctx, theirs, here)
		presenceIn(t, ctx, mine, guest.userID())
		// A cursor said to be in another project's section reaches nobody so.
		sayPresence(t, ctx, mine, w.ws, "project:"+project, 1, 2, at(elsewhere))
		presenceIn(t, ctx, theirs, `"book":null`)

		// The project is taken from the guest, who is out at once and stays so.
		if resp, _ := w.owner.do("DELETE", share, nil); resp.StatusCode != 204 {
			t.Fatalf("unshare = %d", resp.StatusCode)
		}
		presenceIn(t, ctx, mine, "null")
		sayPresence(t, ctx, theirs, w.ws, "project:"+project, 4, 2, at(here))
		sayPresence(t, ctx, mine, w.ws, "project:"+project, 1, 3, at(here))
		quiet(t, ctx, theirs)

		// In the trash it has no room, for a guest or anyone.
		if resp, _ := w.owner.do("PUT", share, nil); resp.StatusCode != 204 {
			t.Fatalf("share again = %d", resp.StatusCode)
		}
		theirs, member := socket(t, ctx, w.s, guest), socket(t, ctx, w.s, dana)
		mine = socket(t, ctx, w.s, w.owner)
		sayPresence(t, ctx, mine, w.ws, "project:"+project, 5, 1, at(here))
		sayPresence(t, ctx, theirs, w.ws, "project:"+project, 6, 1, at(here))
		presenceIn(t, ctx, theirs, w.owner.userID())
		sayPresence(t, ctx, member, w.ws, "project:"+project, 7, 1, at(here))
		presenceIn(t, ctx, member, guest.userID())
		if resp, _ := w.owner.request("DELETE", base+project, nil); resp.StatusCode != 204 {
			t.Fatalf("delete the project = %d", resp.StatusCode)
		}
		// What was on its way before may still come; then nothing does.
		time.Sleep(100 * time.Millisecond)
		// Nor is anyone let in again.
		sayPresence(t, ctx, theirs, w.ws, "project:"+project, 6, 2, `{}`)
		sayPresence(t, ctx, member, w.ws, "project:"+project, 7, 2, `{}`)
		time.Sleep(100 * time.Millisecond)
		sayPresence(t, ctx, mine, w.ws, "project:"+project, 5, 2, `{}`)
		for _, sock := range []*websocket.Conn{theirs, member} {
			none, stop := context.WithTimeout(ctx, 400*time.Millisecond)
			for {
				_, raw, err := sock.Read(none)
				if err != nil {
					break
				}
				var m struct{ Type, Update string }
				_ = json.Unmarshal(raw, &m)
				update, _ := base64.StdEncoding.DecodeString(m.Update)
				if m.Type == "presence" && len(update) > 2 && update[1] == 5 && update[2] >= 2 && strings.Contains(string(update), "book") {
					t.Errorf("heard in the room of a project in the trash: %q", update)
				}
			}
			stop()
		}
	})
}
