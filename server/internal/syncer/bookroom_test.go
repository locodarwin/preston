package syncer

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"
)

const bookRoom = "project:0193a000-0000-7000-8000-00000000000b"

func sayInBook(t *testing.T, h *Hub, c *client, entries ...awarenessEntry) {
	t.Helper()
	raw, _ := json.Marshal(presenceMessage{Type: "presence", Library: "w", Doc: bookRoom, Update: base64.StdEncoding.EncodeToString(encodeAwareness(entries))})
	h.receive(context.Background(), c, raw)
}

// states is what a device is told, each entry as its client and state.
func states(t *testing.T, c *client) string {
	t.Helper()
	var out []string
	for _, e := range heard(t, c) {
		out = append(out, fmt.Sprintf("%d %s", e.client, e.state))
	}
	return strings.Join(out, "; ")
}

// In a book's room a cursor is in a section of that book or nowhere, and a
// state says nothing else.
func TestACursorInABookNamesOnlyItsSections(t *testing.T) {
	h := NewHub(nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	may := allow{"ann": true, "bo": true, "here": true}
	h.SetDocs(may)
	ann, bo := device("ann"), device("bo")
	sayInBook(t, h, bo, awarenessEntry{client: 2, clock: 1, state: `{}`})
	for i, c := range []struct{ state, want string }{
		{`{"book":{"sectionId":"here","anchor":{"tname":"x"},"head":4},"user":{"id":"bo"}}`, `1 {"book":{"anchor":{"tname":"x"},"head":4,"sectionId":"here"},"user":{"id":"ann"}}`},
		{`{"book":{"sectionId":"elsewhere","anchor":1,"head":1}}`, `1 {"book":null,"user":{"id":"ann"}}`},
		{`{"book":{"sectionId":"here","name":"x"},"cursor":{"sectionId":"elsewhere"},"note":"elsewhere"}`, `1 {"book":{"sectionId":"here"},"user":{"id":"ann"}}`},
		{`{"book":"elsewhere"}`, `1 {"book":null,"user":{"id":"ann"}}`},
		{`{"book":{"sectionId":"../elsewhere"}}`, `1 {"book":null,"user":{"id":"ann"}}`},
		{`{"book":null}`, `1 {"book":null,"user":{"id":"ann"}}`},
		{`["elsewhere"]`, ``},
		{`{"book":{"sectionId":"here","anchor":"` + strings.Repeat("a", maxPresenceState) + `"}}`, ``},
	} {
		sayInBook(t, h, ann, awarenessEntry{client: 1, clock: uint64(i + 1), state: c.state}) //nolint:gosec // small
		got := states(t, bo)
		if got != c.want {
			t.Errorf("%.80s reached bo as %s, want %s", c.state, got, c.want)
		}
	}

	// A section that leaves the book is asked about again after a while.
	may["here"] = false
	sayInBook(t, h, ann, awarenessEntry{client: 1, clock: 20, state: `{"book":{"sectionId":"here"}}`})
	if got := states(t, bo); !strings.Contains(got, "here") {
		t.Errorf("asked again at once: %s", got)
	}
	h.mu.Lock()
	h.rooms["w/"+bookRoom].sections["here"] = time.Now().Add(-presenceRecheck)
	h.mu.Unlock()
	sayInBook(t, h, ann, awarenessEntry{client: 1, clock: 21, state: `{"book":{"sectionId":"here"}}`})
	if got := states(t, bo); strings.Contains(got, "here") {
		t.Errorf("a section that is gone is still named: %s", got)
	}
}

// A device has one place in a book. An editor opened again takes the one
// before it off, and the limits on a room and on messages are as they are.
func TestADeviceHasOnePlaceInABook(t *testing.T) {
	h := NewHub(nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	h.SetDocs(allow{"ann": true, "bo": true})
	ann, bo := device("ann"), device("bo")
	sayInBook(t, h, bo, awarenessEntry{client: 2, clock: 1, state: `{}`})
	sayInBook(t, h, ann, awarenessEntry{client: 1, clock: 5, state: `{}`})
	sayInBook(t, h, ann, awarenessEntry{client: 7, clock: 1, state: `{}`})
	if got := states(t, bo); got != `1 {"book":null,"user":{"id":"ann"}}; 1 null; 7 {"book":null,"user":{"id":"ann"}}` {
		t.Errorf("bo heard %s", got)
	}
	var many []awarenessEntry
	for i := range 64 {
		many = append(many, awarenessEntry{client: uint64(100 + i), clock: 1, state: `{}`}) //nolint:gosec // small
	}
	sayInBook(t, h, ann, many...)
	r := h.rooms["w/"+bookRoom]
	mine := 0
	for _, s := range r.states {
		if s.owner == ann {
			mine++
		}
	}
	if mine != 1 || len(r.states) != 2 {
		t.Errorf("ann has %d places of %d", mine, len(r.states))
	}
	// Bo's own stays his.
	sayInBook(t, h, ann, awarenessEntry{client: 2, clock: 9, state: `null`})
	if r.states[2].owner != bo {
		t.Error("ann took bo off")
	}
	for i := range maxStatesPerRoom {
		sayInBook(t, h, device("bo"), awarenessEntry{client: uint64(1000 + i), clock: 1, state: `{}`}) //nolint:gosec // small
	}
	if len(r.states) != maxStatesPerRoom {
		t.Errorf("the room holds %d states, want %d", len(r.states), maxStatesPerRoom)
	}
	// Full, it still lets a device that is in it open its editor again.
	before := len(r.states)
	h.mu.Lock()
	bo.window, bo.sent = time.Time{}, 0
	h.mu.Unlock()
	sayInBook(t, h, bo, awarenessEntry{client: 3, clock: 1, state: `{}`})
	if r.states[3].owner != bo || len(r.states) != before {
		t.Errorf("bo could not open the book again: %d states", len(r.states))
	}
	for range presenceRate + 5 {
		sayInBook(t, h, bo, awarenessEntry{client: 3, clock: uint64(100 + bo.sent), state: `{}`}) //nolint:gosec // small
	}
	if got := r.states[3].clock; got >= 100+presenceRate {
		t.Errorf("message %d in a second was taken", got-100)
	}
}
