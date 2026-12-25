package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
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
	raw, _ := json.Marshal(map[string]string{"type": "presence", "notebook": ws, "doc": doc, "update": base64.StdEncoding.EncodeToString(update)})
	if err := sock.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatal(err)
	}
}

// A guest's device that keeps a note open and says nothing more hears
// nobody in it once its subnotebook is no longer shared with them: that puts the
// device out of its documents, as any other change of access does.
func TestAGuestHearsNobodyInANoteNoLongerShared(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		guest := w.s.join(t, w.owner, w.ws, "gus@example.com", "Gus", "guest")
		subnotebook := w.owner.subnotebook(w.ws, "Shared")
		share := "/notebooks/" + w.ws + "/subnotebooks/" + subnotebook + "/guests/" + guest.userID()
		if resp, _ := w.owner.do("PUT", share, nil); resp.StatusCode != 204 {
			t.Fatalf("share = %d", resp.StatusCode)
		}
		doc := "note:" + w.owner.note(w.ws, subnotebook, "Plan")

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
		// The owner hears the guest's device leave the note.
		gone, done := context.WithTimeout(ctx, 3*time.Second)
		defer done()
		for {
			_, raw, err := mine.Read(gone)
			if err != nil {
				t.Fatalf("the owner never heard the guest leave the note: %v", err)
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
				t.Fatalf("the guest still hears who is in the note: %s", raw)
			case "reset":
				reset = true
			}
		}
		if !reset {
			t.Error("the guest's device was not told its access changed")
		}
	})
}

// presenceIn waits for the next presence message of a note's room that has a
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

// never fails the test if a device hears a word in a room for a while. The socket
// is no use after it.
func never(t *testing.T, ctx context.Context, sock *websocket.Conn, word string) {
	t.Helper()
	ctx, stop := context.WithTimeout(ctx, 400*time.Millisecond)
	defer stop()
	for {
		_, raw, err := sock.Read(ctx)
		if err != nil {
			return
		}
		var m struct{ Type, Update string }
		_ = json.Unmarshal(raw, &m)
		if update, _ := base64.StdEncoding.DecodeString(m.Update); strings.Contains(string(update), word) {
			t.Fatalf("still hears %q", update)
		}
	}
}

// A note that is moved puts out of its room, at once, everyone who does not see
// it where it went, and nobody else.
func TestAMoveEmptiesTheRoomOfWhoCannotFollow(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		dana := w.s.join(t, w.owner, w.ws, "dana@example.com", "Dana", "member")
		guest := w.s.join(t, w.owner, w.ws, "gus@example.com", "Gus", "guest")
		shared, hidden := w.owner.subnotebook(w.ws, "Shared"), w.owner.subnotebook(w.ws, "Hidden")
		if resp, _ := w.owner.do("PUT", "/notebooks/"+w.ws+"/subnotebooks/"+shared+"/guests/"+guest.userID(), nil); resp.StatusCode != 204 {
			t.Fatalf("share = %d", resp.StatusCode)
		}
		note := w.owner.note(w.ws, shared, "Plan")
		doc := "note:" + note
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		mine, danas, theirs := socket(t, ctx, w.s, w.owner), socket(t, ctx, w.s, dana), socket(t, ctx, w.s, guest)
		sayPresence(t, ctx, mine, w.ws, doc, 1, 1, `{}`)
		sayPresence(t, ctx, danas, w.ws, doc, 2, 1, `{}`)
		sayPresence(t, ctx, theirs, w.ws, doc, 3, 1, `{}`)
		presenceIn(t, ctx, theirs, dana.userID())
		presenceIn(t, ctx, mine, guest.userID())

		move := func(subnotebook any) {
			t.Helper()
			if resp, out := w.owner.do("POST", "/notebooks/"+w.ws+"/note-moves", map[string]any{"note_ids": []string{note}, "subnotebook_id": subnotebook}); resp.StatusCode != 200 {
				t.Fatalf("move = %d %v", resp.StatusCode, out)
			}
		}
		// Out of the guest's sight, not the member's.
		move(hidden)
		presenceIn(t, ctx, mine, "null")
		sayPresence(t, ctx, mine, w.ws, doc, 1, 2, `{"at":"hidden"}`)
		presenceIn(t, ctx, danas, `{"at":"hidden"`)
		sayPresence(t, ctx, theirs, w.ws, doc, 3, 2, `{"at":"let in"}`)
		never(t, ctx, theirs, `"at":"hidden"`)
		// Into the owner's own Unfiled, where nobody else is.
		move(nil)
		presenceIn(t, ctx, mine, "null")
		sayPresence(t, ctx, mine, w.ws, doc, 1, 3, `{"at":"mine"}`)
		sayPresence(t, ctx, danas, w.ws, doc, 2, 2, `{"at":"let in"}`)
		never(t, ctx, danas, `"at":"mine"`)
		never(t, ctx, mine, `"at":"let in"`)
	})
}

// Every way that someone stops seeing a note puts them out of its room at once: whoever
// stays hears them go, and they hear and say no more there.
func TestWhoLosesANoteLeavesItsRoom(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newTokenWorld(t, d)
		resp, away := w.owner.do("POST", "/notebooks", map[string]string{"name": "Elsewhere"})
		if resp.StatusCode != 201 {
			t.Fatalf("another notebook = %d", resp.StatusCode)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		for i, way := range []struct {
			name string
			end  func(subnotebook, dana string) (method, path string, body any)
		}{
			{"made private", func(sub, _ string) (string, string, any) {
				return "PUT", "/subnotebooks/" + sub + "/private", map[string]any{"private": true}
			}},
			{"taken to another notebook", func(sub, _ string) (string, string, any) {
				return "PUT", "/subnotebooks/" + sub + "/notebook", map[string]any{"notebookId": away["id"]}
			}},
			{"made a guest", func(_, dana string) (string, string, any) {
				return "PATCH", "/members/" + dana, map[string]any{"role": "guest"}
			}},
			{"taken out of the notebook", func(_, dana string) (string, string, any) { return "DELETE", "/members/" + dana, nil }},
		} {
			dana := w.s.join(t, w.owner, w.ws, "dana"+strconv.Itoa(i)+"@example.com", "Dana", "member")
			sub := w.owner.subnotebook(w.ws, way.name)
			doc := "note:" + w.owner.note(w.ws, sub, "Plan")
			mine, theirs := socket(t, ctx, w.s, w.owner), socket(t, ctx, w.s, dana)
			sayPresence(t, ctx, mine, w.ws, doc, 1, 1, `{}`)
			sayPresence(t, ctx, theirs, w.ws, doc, 2, 1, `{}`)
			presenceIn(t, ctx, mine, dana.userID())
			method, path, body := way.end(sub, dana.userID())
			if resp, out := w.owner.do(method, "/notebooks/"+w.ws+path, body); resp.StatusCode >= 300 {
				t.Fatalf("%s = %d %v", way.name, resp.StatusCode, out)
			}
			if way.name != "taken to another notebook" { // where the owner's own device goes along
				presenceIn(t, ctx, mine, "null")
			}
			sayPresence(t, ctx, theirs, w.ws, doc, 2, 2, `{"at":"let in"}`)
			sayPresence(t, ctx, mine, w.ws, doc, 1, 2, `{"at":"mine"}`)
			never(t, ctx, theirs, `"at":"mine"`)
			never(t, ctx, mine, `"at":"let in"`)
		}
	})
}
