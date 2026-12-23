package syncer

// Presence: who has a note open, and where their cursor is. Devices send Yjs awareness updates over the
// WebSocket; the server passes them to the other devices that have the
// same document open and may see it, and stores nothing.
//
//	{"type":"presence","notebook":"…","doc":"note:…","update":"<base64>"}  either way
//	{"type":"leave","notebook":"…","doc":"note:…"}                         device to server
//
// A document is a note ("note:<id>"). What someone does in it is passed on only
// to those who may know of them there (authz's Meets): a reader is not told to
// the others who only read or comment.
//
// The server stamps every state it passes on with the sender's user ID
// (state.user = {"id": …}) and drops whatever user the device named, so
// nobody shows up as someone else; a Yjs client ID belongs to the first
// connection that uses it in a room. A device that closes the document or
// goes away is announced gone.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/locodarwin/preston/server/internal/authz"
)

const (
	// maxPresenceMessage bounds a message from a device.
	maxPresenceMessage = 16 << 10
	// maxPresenceState bounds one client's state, cursor and all.
	maxPresenceState = 4 << 10
	// maxRoomsPerSocket is how many documents one window can be in.
	maxRoomsPerSocket = 8
	// presenceRate is how many messages a socket may send a second;
	// more are dropped, as a cursor's next move says where it is anyway.
	presenceRate = 40
	// maxClientsPerSocket is how many Yjs clients one window may have in a
	// room (it has one per open document; a few allow for a reload), and
	// maxStatesPerRoom how many states a room holds in all. A client past
	// either is not taken in, so a device claiming new ones forever cannot
	// fill the memory, or what every newcomer is sent.
	maxClientsPerSocket = 4
	maxStatesPerRoom    = 200
)

// DocAccess says whether someone may see a live document, and what they are in
// the subnotebook it is in: an owner, for what is in their own Unfiled.
type DocAccess interface {
	SeesDoc(ctx context.Context, userID, notebookID, doc string) (role authz.SubnotebookRole, sees bool, err error)
}

// noteDoc begins the name of a note's document; its ID follows.
const noteDoc = "note:"

// SetDocs gives the hub what it asks before letting someone into a document.
func (h *Hub) SetDocs(d DocAccess) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.docs = d
}

// room is a document's open devices, each with its person's role there, and
// their states.
type room struct {
	members map[*client]authz.SubnotebookRole
	states  map[uint64]presenceEntry
}

// hears is whether a device is told what another does in a room.
func (r *room) hears(c, of *client) bool {
	return c.userID == of.userID || r.members[c].Meets(r.members[of])
}

type presenceEntry struct {
	clock uint64
	state string // JSON, or "null" for gone
	owner *client
}

type presenceMessage struct {
	Type     string `json:"type"`
	Notebook string `json:"notebook"`
	Doc      string `json:"doc"`
	Update   string `json:"update,omitempty"`
}

// presenceRecheck is how often a device in a room is asked again whether
// it may see the document.
const presenceRecheck = 30 * time.Second

// receive handles a message from a device.
func (h *Hub) receive(ctx context.Context, c *client, raw []byte) {
	now := time.Now()
	if now.Sub(c.window) >= time.Second {
		c.window, c.sent = now, 0
	}
	if c.sent++; c.sent > presenceRate {
		return
	}
	var m presenceMessage
	if json.Unmarshal(raw, &m) != nil || m.Notebook == "" || !validDoc(m.Doc) {
		return
	}
	key := m.Notebook + "/" + m.Doc
	switch m.Type {
	case "leave":
		h.mu.Lock()
		h.leave(c, key)
		h.mu.Unlock()
	case "presence":
		update, err := base64.StdEncoding.DecodeString(m.Update)
		if err != nil {
			return
		}
		entries, err := decodeAwareness(update)
		if err != nil {
			return
		}
		h.mu.Lock()
		checked, joined := c.rooms[key]
		var role authz.SubnotebookRole
		if joined {
			role = h.rooms[key].members[c]
		}
		closed := h.closed
		full := len(c.rooms) >= maxRoomsPerSocket
		docs := h.docs
		h.mu.Unlock()
		// Whether they may see it is asked again now and then: access can
		// end while a document stays open (a subnotebook taken away), and devices renew their presence often.
		if !joined || now.Sub(checked) >= presenceRecheck {
			if docs == nil || (!joined && full) {
				return
			}
			var ok bool
			var err error
			role, ok, err = docs.SeesDoc(ctx, c.userID, m.Notebook, m.Doc)
			if err != nil || !ok {
				if joined && err == nil {
					h.mu.Lock()
					h.leave(c, key)
					h.mu.Unlock()
				}
				return
			}
			checked = now
		}
		h.recheckListeners(ctx, docs, c, key, m.Notebook, m.Doc, now)
		h.mu.Lock()
		defer h.mu.Unlock()
		if _, still := c.rooms[key]; !still && h.closed != closed {
			// Rooms were left meanwhile, perhaps this one for a note that they no
			// longer see. The device's next message asks again.
			return
		}
		r := h.rooms[key]
		if r == nil {
			r = &room{members: map[*client]authz.SubnotebookRole{}, states: map[uint64]presenceEntry{}}
			h.rooms[key] = r
		}
		_, there := r.members[c]
		first := !there
		r.members[c] = role
		c.rooms[key] = checked
		mine := 0
		for _, s := range r.states {
			if s.owner == c {
				mine++
			}
		}
		var passed []awarenessEntry
		for _, e := range entries {
			old, known := r.states[e.client]
			if known && old.owner != c {
				continue // someone else's client
			}
			if !known && e.state != "null" && (mine >= maxClientsPerSocket || len(r.states) >= maxStatesPerRoom) {
				continue // one client too many
			}
			if known && e.clock <= old.clock && e.state != "null" {
				continue // older than what is held
			}
			state, ok := stampState(e.state, c.userID)
			if !ok {
				continue
			}
			e.state = state
			if state == "null" {
				if known {
					mine--
				}
				delete(r.states, e.client)
			} else {
				if !known {
					mine++
				}
				r.states[e.client] = presenceEntry{clock: e.clock, state: state, owner: c}
			}
			passed = append(passed, e)
		}
		if len(passed) > 0 {
			h.toRoom(r, c, m.Notebook, m.Doc, encodeAwareness(passed))
		}
		if first {
			// A device that just opened the document hears who else has it.
			var others []awarenessEntry
			for id, s := range r.states {
				if s.owner != c && r.hears(c, s.owner) {
					others = append(others, awarenessEntry{client: id, clock: s.clock, state: s.state})
				}
			}
			if len(others) > 0 {
				h.sendPresence(c, m.Notebook, m.Doc, encodeAwareness(others))
			}
		}
	}
}

// DocClosed takes whoever no longer sees a document out of its room, those not
// in sees: it moved to where they are not.
func (h *Hub) DocClosed(notebookID, doc string, sees map[string]bool) {
	key := notebookID + "/" + doc
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed++
	if r := h.rooms[key]; r != nil {
		for c := range r.members {
			if !sees[c.userID] {
				h.leave(c, key)
			}
		}
	}
}

// recheckListeners asks again, on the same clock as a sender, whether the
// devices that would hear an update may still see the document. A device
// that only listens is never asked as it speaks, and access can end in
// ways the hub is not told of, so one that lost the document leaves the
// room here, before anything more reaches it. One whose answer fails is
// asked again next time.
func (h *Hub) recheckListeners(ctx context.Context, docs DocAccess, from *client, key, ws, doc string, now time.Time) {
	h.mu.Lock()
	var due []*client
	if r := h.rooms[key]; r != nil {
		for m := range r.members {
			if m != from && now.Sub(m.rooms[key]) >= presenceRecheck {
				due = append(due, m)
			}
		}
	}
	h.mu.Unlock()
	if len(due) == 0 || docs == nil {
		return
	}
	roles := make([]authz.SubnotebookRole, len(due))
	sees := make([]bool, len(due))
	failed := make([]bool, len(due))
	for i, m := range due {
		role, ok, err := docs.SeesDoc(ctx, m.userID, ws, doc)
		roles[i], sees[i], failed[i] = role, ok, err != nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[key]
	for i, m := range due {
		if r == nil || failed[i] {
			continue
		}
		_, there := r.members[m]
		switch {
		case !there:
		case sees[i]:
			m.rooms[key] = now
			r.members[m] = roles[i]
		default:
			h.leave(m, key)
		}
	}
}

// leave takes a device out of a document's room and tells the others its
// clients are gone. h.mu is held.
func (h *Hub) leave(c *client, key string) {
	r := h.rooms[key]
	delete(c.rooms, key)
	if r == nil {
		return
	}
	if _, there := r.members[c]; !there {
		return
	}
	var gone []awarenessEntry
	for id, s := range r.states {
		if s.owner == c {
			gone = append(gone, awarenessEntry{client: id, clock: s.clock + 1, state: "null"})
			delete(r.states, id)
		}
	}
	if len(gone) > 0 {
		ws, doc, _ := strings.Cut(key, "/")
		h.toRoom(r, c, ws, doc, encodeAwareness(gone))
	}
	delete(r.members, c)
	if len(r.members) == 0 {
		delete(h.rooms, key)
	}
}

// leaveAll takes a device out of every room, as its socket closes, or of
// one notebook's rooms, as its access changes. h.mu is held.
func (h *Hub) leaveAll(c *client, notebookID string) {
	for key := range c.rooms {
		if notebookID == "" || strings.HasPrefix(key, notebookID+"/") {
			h.leave(c, key)
		}
	}
}

// toRoom passes an update to every device in a room that may know of the
// sender. h.mu is held.
func (h *Hub) toRoom(r *room, from *client, ws, doc string, update []byte) {
	for m := range r.members {
		if m != from && r.hears(m, from) {
			h.sendPresence(m, ws, doc, update)
		}
	}
}

// sendPresence queues a presence message, or drops it when the device is
// behind: unlike a poke it is no loss, the next one says where things are.
func (h *Hub) sendPresence(c *client, ws, doc string, update []byte) {
	raw, _ := json.Marshal(presenceMessage{Type: "presence", Notebook: ws, Doc: doc, Update: base64.StdEncoding.EncodeToString(update)})
	select {
	case c.send <- raw:
	default:
	}
}

// validDoc says whether a document's name is one presence knows.
func validDoc(doc string) bool {
	id, ok := strings.CutPrefix(doc, noteDoc)
	return ok && idPattern.MatchString(id)
}

// stampState makes a state the sender's: its user is their ID alone.
func stampState(state, userID string) (string, bool) {
	if state == "null" {
		return state, true
	}
	if len(state) > maxPresenceState {
		return "", false
	}
	var obj map[string]any
	if json.Unmarshal([]byte(state), &obj) != nil || obj == nil {
		return "", false
	}
	obj["user"] = map[string]any{"id": userID}
	b, err := json.Marshal(obj)
	return string(b), err == nil
}

// The awareness update format (y-protocols): a count, then each client's
// ID, clock and state as JSON, numbers as lib0 varuints.

type awarenessEntry struct {
	client, clock uint64
	state         string
}

var errAwareness = errors.New("not an awareness update")

func decodeAwareness(b []byte) ([]awarenessEntry, error) {
	pos := 0
	uint := func() (uint64, error) {
		var v uint64
		for shift := 0; shift < 64; shift += 7 {
			if pos >= len(b) {
				return 0, errAwareness
			}
			x := b[pos]
			pos++
			v |= uint64(x&0x7f) << shift
			if x < 0x80 {
				return v, nil
			}
		}
		return 0, errAwareness
	}
	n, err := uint()
	if err != nil || n > 64 {
		return nil, errAwareness
	}
	out := make([]awarenessEntry, 0, n)
	for range n {
		id, err := uint()
		if err != nil {
			return nil, err
		}
		clock, err := uint()
		if err != nil {
			return nil, err
		}
		size, err := uint()
		if err != nil || size > uint64(len(b)-pos) {
			return nil, errAwareness
		}
		out = append(out, awarenessEntry{client: id, clock: clock, state: string(b[pos : pos+int(size)])})
		pos += int(size)
	}
	return out, nil
}

func encodeAwareness(entries []awarenessEntry) []byte {
	var b []byte
	put := func(v uint64) {
		for v >= 0x80 {
			b = append(b, byte(v)|0x80)
			v >>= 7
		}
		b = append(b, byte(v))
	}
	put(uint64(len(entries)))
	for _, e := range entries {
		put(e.client)
		put(e.clock)
		put(uint64(len(e.state)))
		b = append(b, e.state...)
	}
	return b
}

// SeesDoc says whether someone may be in a note's live document, and what they
// are where it is.
func (s *Service) SeesDoc(ctx context.Context, userID, notebookID, doc string) (authz.SubnotebookRole, bool, error) {
	if !validDoc(doc) {
		return "", false, nil
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return "", false, nil //nolint:nilerr // not a member: no
	}
	at, err := s.places(ctx, s.st.DB(), []string{strings.TrimPrefix(doc, noteDoc)})
	if err != nil {
		return "", false, err
	}
	for _, p := range at {
		if p.notebookID != notebookID || !v.sees(p.in) {
			break
		}
		if subnotebook, ok := p.in.subnotebook(); ok {
			return v.in(subnotebook), true, nil
		}
		return authz.SubnotebookOwner, true, nil
	}
	return "", false, nil
}
