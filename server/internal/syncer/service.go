// Package syncer keeps every device's copy of a notebook in step with the
// server. Clients send operations (ops) that set fields on rows; the server
// merges them field by field, last writer wins by HLC, records each
// accepted change in a numbered log, and tells connected clients to pull.
package syncer

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// Row is a synced row as clients see it.
type Row struct {
	Entity string            `json:"entity"`
	ID     string            `json:"id"`
	Fields map[string]any    `json:"fields"`
	Clocks map[string]string `json:"clocks"`
	// TrashedAt is, in the trash's list alone, the server's own time of
	// its last write to the row (its deletion, as a rule), which Purge
	// counts from; deleted_at is whatever the deleting device sent.
	TrashedAt *time.Time `json:"trashedAt,omitempty"`
}

// Change is one accepted op from the log: the fields it changed, their
// new values and HLCs.
type Change struct {
	Seq    int64             `json:"seq"`
	Entity string            `json:"entity"`
	ID     string            `json:"id"`
	Fields map[string]any    `json:"fields"`
	Clocks map[string]string `json:"clocks"`
	// Gone says to let go of a note and everything on it: it is out of the
	// person's sight, or gone for good. Fields and Clocks are empty.
	Gone bool `json:"gone,omitempty"`
}

// Op sets fields on one row. Creating a row is an op on an ID the server
// has not seen; deleting is setting deleted_at.
type Op struct {
	OpID   string                     `json:"opId"`
	Entity string                     `json:"entity"`
	ID     string                     `json:"id"`
	HLC    string                     `json:"hlc"`
	Fields map[string]json.RawMessage `json:"fields"`
	// Was is what the lists and the words among Fields were where the op was made (lists.go,
	// words.go).
	Was map[string]json.RawMessage `json:"was,omitempty"`
	// Own is, of each of those words, where what was typed there last begins and
	// ends, in letters.
	Own map[string][2]int `json:"own,omitempty"`
	// Restore says this row of a document puts back what a text said before,
	// and is not typing: it does not join the version that someone's typing is
	// making in the history, which stays as the text was until now.
	Restore bool `json:"restore,omitempty"`
	// IfBlank says a note is to go in the trash, or a field off its note, only if there
	// is nothing in it, which the server decides (blank.go).
	IfBlank bool `json:"ifBlank,omitempty"`
	// KeepHistory has a note that goes for having nothing in it keep its history, as
	// any other in the trash does: Tidy, which did not see it emptied, says so.
	KeepHistory bool `json:"keepHistory,omitempty"`

	// trusted ops come from the server itself (an upload creating its
	// attachment row) and may set server-only fields.
	trusted bool
	// rest is set on a write through the REST endpoints (rest.go): the
	// server stamps its HLC, and it may need its row to exist or not.
	rest *restCond
	// derived ops are the server's own, following a change to a live
	// document (docs.go): its rendered notes, its merged rows.
	derived bool
	// serverID says the server chose the row's ID (a REST create that
	// names none), rather than whoever sent the op.
	serverID bool
}

// Result says what became of one op.
type Result struct {
	OpID   string `json:"opId"`
	Status string `json:"status"` // applied, duplicate or rejected
	// Message explains a rejection, and Row is the server's copy of the
	// row so the client can undo its optimistic change. Row is nil when
	// the row does not exist on the server. An applied op that put a note
	// somewhere other than it asked for has Row too, saying where, and one
	// that was not taken whole has Message, saying what was left out.
	Message string `json:"message,omitempty"`
	// Code tells some rejections apart: note_locked for a change to a
	// locked note, doc_full for a row of a document too large to take more,
	// doc_refused for one refused for what it holds (RefusedCode), and
	// placed_elsewhere for a row that was saved as another (PlacedCode).
	Code string `json:"code,omitempty"`
	Row  *Row   `json:"row,omitempty"`
	// HLC is the clock an applied op's fields were given where that is not the
	// op's own (overAhead). The device puts it on what it holds.
	HLC string `json:"hlc,omitempty"`

	// reason is the rejection, with its kind, for REST; created says an
	// applied op made its row; reset names the people whose access it
	// changed (resetAcross), and moved the notes it took to another scope,
	// all told of once it commits.
	reason  *rejection
	created bool
	reset   []string
	// events are what a person's rules may wait for (rules.go).
	events []noteEvent
	moved  []movedNote
}

// Snapshot is a notebook's live rows and the change number they reflect.
type Snapshot struct {
	SnapshotHead
	Rows []Row `json:"rows"`
}

// SnapshotHead is what a snapshot says before its rows.
type SnapshotHead struct {
	Seq int64 `json:"seq"`
	// Epoch is sent back with every pull; see Service.Epoch.
	Epoch string `json:"epoch"`
	// Subnotebooks is the role the person was given in each subnotebook they were given
	// one in. With whose each subnotebook is, whether it is private, and their
	// role in the notebook, a device works out what they may do in any of them
	// (authz.InSubnotebook). Whoever's role changes loads a new snapshot.
	Subnotebooks map[string]authz.SubnotebookRole `json:"subnotebooks"`
}

// Changes is a page of the log after a given change number.
type Changes struct {
	Seq     int64    `json:"seq"` // pull after this next time
	More    bool     `json:"more"`
	Changes []Change `json:"changes"`
}

// Notifier hears about committed changes, to poke the clients of the people
// who can see any of them.
type Notifier interface {
	Changed(notebookID string, seq int64, userIDs []string)
}

// accessNotifier is a Notifier that is also told when a member's access to
// a notebook's subnotebooks changed (the hub, which takes their devices out
// of the documents they had open there).
type accessNotifier interface {
	AccessChanged(notebookID, userID string)
}

// roomNotifier is a Notifier that is also told when a live document is no
// longer for some people to be in: all but those it is given (the hub, which
// takes them out of its room).
type roomNotifier interface {
	DocClosed(notebookID, doc string, sees map[string]bool)
}

// tellAccessChanged tells the notifier, after the commit, of the people a
// move between subnotebooks reset.
func (s *Service) tellAccessChanged(notebookID string, userIDs []string) {
	n, ok := s.notify.(accessNotifier)
	if !ok {
		return
	}
	for _, id := range userIDs {
		n.AccessChanged(notebookID, id)
	}
}

const (
	maxOpsPerPush  = 500
	maxChangesNote = 500
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// Service is the sync API used by the HTTP handlers.
type Service struct {
	st     *store.Store
	log    *slog.Logger
	notify Notifier
	watch  Watcher
	// handedOver hears of a subnotebook that goes to someone else.
	handedOver func(context.Context, store.Queries, HandedOver) error
	now        func() time.Time
	// epoch caches the sync epoch, which changes only while the server is
	// stopped (a restore).
	epochMu sync.Mutex
	epoch   string
	// pause is called at the points of a read where a move may come in
	// between (at), in tests.
	pause func(step string)
	// compactHeld holds back compacting a document (docs.go) after a
	// try that could not be made, by its note's ID, until the time.
	compactMu   sync.Mutex
	compactHeld map[string]time.Time
}

// New builds the service. notify may be nil.
func New(st *store.Store, log *slog.Logger, notify Notifier) *Service {
	return &Service{st: st, log: log, notify: notify, now: store.Now}
}

// viewer is one member's view of a notebook.
type viewer struct {
	userID string
	// actor is who what they do shows as: the person, or a bot of theirs (agent.go).
	actor string
	// undoes is whose work they take back, which is then theirs to change (runs.go).
	undoes string
	// only is what an agent reaches of the notebook, or nil for all that its person does.
	only *reach
	role authz.Role
	// subnotebooks are what they are in its subnotebooks.
	subnotebooks *access.Person
	// resetSeq is the change number at which the member's access last
	// changed: a copy pulled from before it is wrong for them now.
	resetSeq int64
	// server marks a viewer the server makes to act for itself (Forget,
	// as an account is deleted), not someone's access read from their
	// membership.
	server bool
	// all marks one that sees and may do everything, in private subnotebooks and
	// in everyone's Unfiled too.
	all bool
}

// serverViewer is the server acting for itself in someone's name.
func serverViewer(userID string) *viewer {
	return &viewer{userID: userID, actor: userID, role: authz.Owner, server: true, all: true}
}

// is says whether what names someone names who this is.
func (v *viewer) is(id any) bool { return id == v.actor || v.undoes != "" && id == v.undoes }

// self is who a field that only takes oneself is to name: what is private is the person's,
// whoever did it for them.
func (v *viewer) self(e *entity, f *field) string {
	if f.name == e.privateTo {
		return v.userID
	}
	return v.actor
}

func (v *viewer) guest() bool { return v.role == authz.Guest }

// maxNoteDrawings bounds a note's live drawings, and maxDrawingShapes a
// drawing's live shapes.
const (
	maxNoteDrawings  = 50
	maxDrawingShapes = 2_000
)

// maxNotebookThemes bounds the themes a notebook offers.
const maxNotebookThemes = 10

func (s *Service) viewer(ctx context.Context, q store.Queries, userID, notebookID string) (*viewer, error) {
	if _, err := q.GetNotebook(ctx, notebookID); errors.Is(err, sql.ErrNoRows) {
		return nil, apperr.New(apperr.NotFound, "No such notebook.")
	} else if err != nil {
		return nil, err
	}
	m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: userID})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, apperr.New(apperr.NotFound, "No such notebook.")
	}
	if err != nil {
		return nil, err
	}
	v := &viewer{userID: userID, actor: userID, role: authz.Role(m.Role), resetSeq: m.ResetSeq}
	if v.subnotebooks, err = access.Of(ctx, q, notebookID, userID, v.role); err != nil {
		return nil, err
	}
	v.narrow(ctx, notebookID)
	return v, nil
}

// Bootstrap returns every row of the notebook the user may see, the trash
// included: rows deleted but not yet purged, and the rows hanging off a
// deleted note. A device that bootstrapped without them would turn a later
// change to one (a restore from the trash, an edit made offline) into a
// row holding only the fields changed, with no title and no deleted_at.
func (s *Service) Bootstrap(ctx context.Context, userID, notebookID string) (*Snapshot, error) {
	var snap *Snapshot
	err := s.StreamBootstrap(ctx, userID, notebookID, func(head SnapshotHead) error {
		snap = &Snapshot{SnapshotHead: head, Rows: []Row{}}
		return nil
	}, func(r Row) error {
		snap.Rows = append(snap.Rows, r)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return snap, nil
}

// StreamBootstrap is Bootstrap a row at a time, so a large notebook is
// sent without ever being held whole: start gets what comes before the
// first row, and the first error from either stops it.
func (s *Service) StreamBootstrap(ctx context.Context, userID, notebookID string, start func(SnapshotHead) error, emit func(Row) error) error {
	// The change number is read before the rows, so a change committed in
	// between is in the rows and also pulled again later. Applying it twice
	// is harmless; missing it would not be. It is read before the viewer's
	// access too: a reset committed after it is past the snapshot's number,
	// so the next pull answers 410 even though the rows were filtered by
	// the access from before.
	seq, err := s.st.GetChangeSeq(ctx, notebookID)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.NotFound, "No such notebook.")
	}
	if err != nil {
		return err
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return err
	}
	epoch, err := s.Epoch(ctx)
	if err != nil {
		return err
	}
	if err := start(SnapshotHead{Seq: seq, Epoch: epoch, Subnotebooks: v.subnotebooks.Given()}); err != nil {
		return err
	}
	var failed error
	err = s.visible(ctx, v, notebookID, syncOrder, true, func(e *entity, r *row) {
		if failed == nil {
			failed = emit(r.snapshot(e))
		}
	})
	if err != nil {
		return err
	}
	return failed
}

// Rows returns the live rows of the named entities that a member sees in
// a notebook now, as Bootstrap would send them, in sync order. It fails
// with NotFound when the user is not a member.
func (s *Service) Rows(ctx context.Context, userID, notebookID string, names ...string) ([]Row, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	var read []string
	// Rows that hang off others need those read first, and what those hang
	// off before them.
	needed := map[string]bool{}
	for _, name := range names {
		for e := entities[name]; e != nil; e = entities[e.parentEntity] {
			needed[e.name] = true
		}
	}
	for _, name := range syncOrder {
		if needed[name] {
			read = append(read, name)
		}
	}
	out := []Row{}
	err = s.visible(ctx, v, notebookID, read, false, func(e *entity, r *row) {
		if slices.Contains(names, e.name) {
			out = append(out, r.snapshot(e))
		}
	})
	return out, err
}

// visible calls emit for every live row of the named entities, read in
// that order, that the viewer may see; with deleted, for the rows still
// kept after their deletion (the trash) too.
func (s *Service) visible(ctx context.Context, v *viewer, notebookID string, names []string, deleted bool, emit func(*entity, *row)) error {
	d := s.st.DB()
	// The notes emitted: what is on any other is left out.
	notes := map[string]bool{}
	// The scopes of what other rows hang off, filled as it is read.
	scopes := map[string]map[string]scope{}
	for _, name := range names {
		if above := entities[name].parentEntity; above != "" && above != "note" {
			scopes[above] = map[string]scope{}
		}
	}
	// The subnotebooks as they were before the viewer's access to them was read:
	// one made since, which may be private, is left to the next pull.
	known, err := s.knownSubnotebooks(ctx, v, notebookID)
	if err != nil {
		return err
	}
	for _, name := range names {
		e := entities[name]
		list := listRows
		if deleted {
			list = listAll
		}
		rows, err := list(ctx, d, d.Dialect, e, notebookID)
		if err != nil {
			return err
		}
		// A note may have moved since the scopes were read or while these rows
		// were. Where each is now is read after them, and one that comes or goes
		// meanwhile is left out with all that is on it: the marker of its move
		// has a number past the snapshot's, so the next pull settles it.
		var now map[string]notePlace
		if e.name == "note" || e.parentEntity == "note" {
			s.at("read " + e.name)
			now = map[string]notePlace{}
			if err := s.readPlaces(ctx, d, now, "notebook_id = ?", notebookID); err != nil {
				return err
			}
		}
		for _, r := range rows {
			var in scope
			if e.parentEntity == "note" {
				id, _ := r.values[e.parent].(string)
				if at, there := now[id]; !notes[id] || !there || !v.sees(at.in) {
					continue
				}
				emit(e, r)
				continue
			}
			if e.name == "note" {
				if at, there := now[r.id]; !there || !v.sees(at.in) {
					continue
				}
			}
			if e.parent == "" {
				in = ownScope(e, r)
			} else {
				id, _ := r.values[e.parent].(string)
				above, ok := scopes[e.parentEntity][id]
				if !ok {
					continue // what it hangs off is deleted
				}
				in = above
			}
			if byID, ok := scopes[e.name]; ok {
				byID[r.id] = in
			}
			if subnotebook, ok := in.subnotebook(); ok && !known[subnotebook] {
				continue
			}
			if v.sees(in) {
				if e.name == "note" {
					notes[r.id] = true
				}
				// What a purge left for a picture's sake is gone, and the picture alone is told
				// of: a device lets go of the files that the server's copy has no row of.
				if !isEmptied(e, r) {
					emit(e, r)
				}
			}
		}
	}
	return nil
}

// changeData is a change_log row's data column.
type changeData struct {
	Fields map[string]any    `json:"fields"`
	Clocks map[string]string `json:"clocks"`
}

// maxPullBytes is about how much one answer to a pull holds: it ends after the
// change that takes it past this, and the device asks for the rest. A variable
// for tests.
var maxPullBytes = 4 << 20

// Pull returns the changes after change number `after`, in the order to apply
// them in. A note that came into sight comes whole, and one that left it as
// gone (moved.go). A client that is
// ahead of the server (the database was restored from a backup), behind
// the compacted part of the log, or behind the moment the user's access
// changed (store.ResetMember), gets a Gone error and must bootstrap again.
func (s *Service) Pull(ctx context.Context, userID, notebookID string, after int64) (*Changes, error) {
	// Whoever may not see the notebook is told so before anything else.
	if _, err := s.viewer(ctx, s.st, userID, notebookID); err != nil {
		return nil, err
	}
	current, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	if after > current || after < 0 {
		return nil, outOfStep()
	}
	logged, err := s.st.ListChanges(ctx, sqlitedb.ListChangesParams{NotebookID: notebookID, After: after, MaxRows: maxChangesNote})
	if err != nil {
		return nil, err
	}
	// The floor is read after the changes: compaction raises it in the
	// same transaction as it deletes, so if any change after `after` was
	// gone when they were read, the floor read now says so.
	floor, err := s.st.GetLogFloor(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	if after < floor {
		return nil, apperr.New(apperr.Gone, "This device has been away longer than the server keeps changes, so its copy will be reloaded.")
	}
	// Their access is read after the changes too: read before, it would let
	// through what is in a private subnotebook made in between, and miss a reset,
	// whose number the note would be past, so no later pull would answer 410.
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	if after < v.resetSeq {
		return nil, accessChanged()
	}
	// Where the notes these are about are now is read last of all.
	s.at("log read")
	var ids []string
	for _, c := range logged {
		if c.NoteID.Valid {
			ids = append(ids, c.NoteID.String)
		}
	}
	slices.Sort(ids)
	places, err := s.places(ctx, s.st.DB(), slices.Compact(ids))
	if err != nil {
		return nil, err
	}
	out := &Changes{Seq: after, More: len(logged) == maxChangesNote, Changes: []Change{}}
	told := map[string]bool{} // the notes sent whole, or as gone
	size := 0
	for _, c := range logged {
		if size >= maxPullBytes {
			out.More = true
			break
		}
		out.Seq = c.Seq
		note := c.NoteID.String
		if !v.sees(scope(c.Scope.String)) || told[note] && note != "" {
			continue
		}
		at, there := places[note]
		there = there && at.notebookID == notebookID && !at.emptied
		if c.Moved {
			var data moveData
			if err := json.Unmarshal([]byte(c.Data), &data); err != nil {
				return nil, err
			}
			if data.Other != "" && v.sees(scope(data.Other)) {
				continue // the change itself says it all
			}
			told[note] = true
			if there && v.sees(at.in) {
				whole, bytes, err := s.wholeNote(ctx, v, notebookID, note, c.Seq)
				if err != nil {
					return nil, err
				}
				if whole != nil {
					out.Changes = append(out.Changes, whole...)
					size += bytes
					continue
				}
			}
			out.Changes = append(out.Changes, goneChange(c.Seq, note))
			continue
		}
		if note != "" && !there {
			told[note] = true
			out.Changes = append(out.Changes, goneChange(c.Seq, note))
			continue
		}
		if note != "" && !v.sees(at.in) {
			continue // its marker, further on, says that it is gone
		}
		var data changeData
		if err := json.Unmarshal([]byte(c.Data), &data); err != nil {
			return nil, err
		}
		size += 200 + len(c.Data)
		out.Changes = append(out.Changes, Change{Seq: c.Seq, Entity: c.Entity, ID: c.EntityID, Fields: data.Fields, Clocks: data.Clocks})
	}
	return out, nil
}

func outOfStep() error {
	return apperr.New(apperr.Gone, "This device's copy is out of step with the server and will be reloaded.")
}

func accessChanged() error {
	return apperr.New(apperr.Gone, "What you can see in this notebook changed, so this device's copy will be reloaded.")
}

// rejection is an op the server refuses; it rolls back the op's
// transaction and is reported in the op's Result. Its kind and field are
// for REST, which answers with them; sync sends only the message.
type rejection struct {
	msg   string
	kind  apperr.Kind
	field string
	// code tells a refusal apart for the app (LockedCode).
	code string
	// full names a note whose document was refused a row for its size: the
	// server compacts it once the op's transaction is over (docs.go).
	full string
}

func (r *rejection) Error() string { return r.msg }

// resetAcross resets the copy of everyone who sees one of two scopes and not
// the other, when a row moves between them. The change log holds only the
// fields an op changed, and logs a file's versions under the scope they were
// in then: someone who now sees the row would get a few fields of it and none
// of what hangs off it, and one who no longer sees it would keep a stale copy.
// Such moves of files are rare, so they load afresh; notes move all the time, and
// have a way of their own (moved.go). It returns the people it reset, to
// be told once the change commits: a device of one that lost the row leaves
// its live documents then, as on any other change of access, rather than
// hearing who is in them.
func resetAcross(ctx context.Context, q store.Queries, notebookID string, before, after scope) ([]string, error) {
	people, err := everyViewer(ctx, q, notebookID)
	if err != nil {
		return nil, err
	}
	var reset []string
	for _, v := range people {
		if v.sees(before) == v.sees(after) {
			continue
		}
		if err := store.ResetMember(ctx, q, notebookID, v.userID); err != nil {
			return nil, err
		}
		reset = append(reset, v.userID)
	}
	return reset, nil
}

func reject(format string, args ...any) error {
	return &rejection{msg: fmt.Sprintf(format, args...), kind: apperr.Invalid}
}

// refuse is reject with a kind other than Invalid, or naming the field at
// fault.
func refuse(kind apperr.Kind, field, format string, args ...any) error {
	return &rejection{msg: fmt.Sprintf(format, args...), kind: kind, field: field}
}

// Push applies ops in order and reports on each. It returns the
// notebook's change number afterward.
func (s *Service) Push(ctx context.Context, userID, notebookID string, ops []Op) ([]Result, int64, error) {
	return s.PushFrom(ctx, userID, notebookID, NoSeq, ops)
}

// NoSeq is for a push that does not say what its device last pulled.
const NoSeq = -1

// PushFrom is Push from a device whose copy is as of change number at. When
// the person's access changed after that, none of it is taken: the device
// loads what they may see now first, knows from it which of its edits can
// still be sent, and sets the others aside, rather than having some of a
// week's edits refused one by one halfway through a change made of several.
// Nor is it when the device is ahead of the server: the database is an older
// one, put back.
func (s *Service) PushFrom(ctx context.Context, userID, notebookID string, at int64, ops []Op) ([]Result, int64, error) {
	if len(ops) > maxOpsPerPush {
		return nil, 0, apperr.New(apperr.Invalid, "At most %d operations per push.", maxOpsPerPush)
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, 0, err
	}
	if at != NoSeq && at < v.resetSeq {
		return nil, 0, accessChanged()
	}
	// What the rules do comes with the device's next pull, of which it is told.
	ctx, rules := s.thenRules(ctx, userID)
	defer rules()
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return nil, 0, err
	}
	if at > since {
		return nil, 0, outOfStep()
	}
	results := make([]Result, len(ops))
	applied := false
	for i, op := range ops {
		res, changed, err := s.apply(ctx, v, notebookID, op)
		if err != nil {
			return nil, 0, err
		}
		results[i] = res
		applied = applied || changed
	}
	seq, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return nil, 0, err
	}
	if applied {
		s.tell(ctx, notebookID, since, seq)
	}
	return results, seq, nil
}

// tell pokes the devices of whoever can see a change made after change number
// since, and the watchers. Someone who sees none of them is not told there
// was one: when others work, in what they are not shown, is not theirs to
// know.
func (s *Service) tell(ctx context.Context, notebookID string, since, seq int64) {
	if s.watch != nil {
		s.watch.Committed()
	}
	if s.notify == nil {
		return
	}
	// The change is made, whatever became of the request that made it.
	ctx = context.WithoutCancel(ctx)
	who, err := s.whoSees(ctx, notebookID, since, seq)
	if err != nil {
		// Each device still finds it at its next pull.
		s.log.Warn("poke: who sees a change", "notebook", notebookID, "err", err)
		return
	}
	s.notify.Changed(notebookID, seq, who)
}

func (s *Service) whoSees(ctx context.Context, notebookID string, since, seq int64) ([]string, error) {
	scopes, err := s.st.ListChangedScopes(ctx, sqlitedb.ListChangedScopesParams{NotebookID: notebookID, After: since, UpTo: seq})
	if err != nil {
		return nil, err
	}
	people, err := everyViewer(ctx, s.st, notebookID)
	if err != nil {
		return nil, err
	}
	var who []string
	for _, v := range people {
		if slices.ContainsFunc(scopes, func(in sql.NullString) bool { return v.sees(scope(in.String)) }) {
			who = append(who, v.userID)
		}
	}
	return who, nil
}

// inNotebook runs fn, which may run more than once and so starts whatever it
// sets outside itself over, in a transaction that holds the notebook's row from the
// start on Postgres, so that everything that changes a notebook takes turns
// there as SQLite's write transactions do: what fn reads stays as it is
// until it is done, and no two can each hold what the other waits for (a
// rename wants the documents that link to it, whose rows typing in them
// would hold; both want the notebook's row for their change's number).
func (s *Service) inNotebook(ctx context.Context, notebookID string, fn func(q store.Queries, tx *sql.Tx) error) error {
	return s.st.InTxConn(ctx, func(q store.Queries, tx *sql.Tx) error {
		if s.st.DB().Dialect == db.Postgres {
			if err := q.LockNotebook(ctx, notebookID); err != nil {
				return err
			}
		}
		return fn(q, tx)
	})
}

// apply merges one op in its own transaction. It reports whether the log
// grew.
func (s *Service) apply(ctx context.Context, v *viewer, notebookID string, op Op) (Result, bool, error) {
	res := Result{OpID: op.OpID, Status: "applied"}
	e := entities[op.Entity]
	now := s.now()
	switch {
	case !idPattern.MatchString(op.OpID):
		return Result{OpID: op.OpID, Status: "rejected", Message: "The operation has no valid ID."}, false, nil
	case e == nil:
		res.Status, res.Message = "rejected", fmt.Sprintf("%q is not something Preston syncs.", op.Entity)
		return res, false, nil
	case !idPattern.MatchString(op.ID):
		res.Status, res.Message = "rejected", "The row has no valid ID."
		return res, false, nil
	}
	if op.rest == nil {
		if err := checkHLC(op.HLC, now); err != nil {
			res.Status, res.Message = "rejected", err.Error()
			return res, false, nil
		}
	}

	changed, created := false, false
	d := s.st.DB()
	err := s.inNotebook(ctx, notebookID, func(q store.Queries, tx *sql.Tx) error {
		// The store may run this again: nothing of the last try stays.
		res, changed, created = Result{OpID: op.OpID, Status: "applied"}, false, false
		return s.applyIn(ctx, q, tx, v, notebookID, op, now, &res, &changed, &created)
	})
	var rej *rejection
	if errors.As(err, &rej) {
		if rej.full != "" && s.compactFull(ctx, v, notebookID, rej.full) {
			rej.msg = fullMessage(true)
		}
		res.Status, res.Message, res.Code, res.reason = "rejected", rej.msg, rej.code, rej
		current, err := loadRow(ctx, d, d.Dialect, e, op.ID)
		if err != nil {
			return res, false, err
		}
		in, err := scopeOf(ctx, d, d.Dialect, e, current)
		if err != nil {
			return res, false, err
		}
		if current.exists && current.notebookID == notebookID && v.sees(in) {
			snap := current.snapshot(e)
			res.Row = &snap
		}
		return res, false, nil
	}
	res.created = created
	if err == nil {
		s.tellAccessChanged(notebookID, res.reset)
		s.tellMoved(ctx, notebookID, res.moved)
		happened(ctx, res.events)
		if e.name == "note" && op.synced() {
			err = s.sayWhere(ctx, v, notebookID, op, &res)
		}
	}
	return res, changed, err
}

// sayWhere gives the answer to an op the note as it is when that is somewhere
// other than the op said.
func (s *Service) sayWhere(ctx context.Context, v *viewer, notebookID string, op Op, res *Result) error {
	if !slices.ContainsFunc(placed, func(name string) bool { return op.Fields[name] != nil }) {
		return nil
	}
	d := s.st.DB()
	e := entities["note"]
	r, err := loadRow(ctx, d, d.Dialect, e, op.ID)
	if err != nil || !r.exists || r.notebookID != notebookID || !v.sees(ownScope(e, r)) {
		return err
	}
	for _, name := range placed {
		if asked, given := op.Fields[name]; given {
			if val, err := decode(e.field(name), asked); err == nil && val != r.values[name] {
				snap := r.snapshot(e)
				res.Row = &snap
				return nil
			}
		}
	}
	return nil
}

// applyIn is apply's work inside its transaction, so the server can apply
// ops of its own in the same one (docs.go): the body a live document
// renders to, and a document's rows made from a write to a body.
func (s *Service) applyIn(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, notebookID string, op Op, now time.Time, res *Result, changed, created *bool) error {
	e := entities[op.Entity]
	d := s.st.DB()
	// Access as it is now, not as it was when the push began: someone
	// removed, demoted or given fewer subnotebooks meanwhile goes no further.
	if !v.server {
		m, err := q.GetMembership(ctx, sqlitedb.GetMembershipParams{NotebookID: notebookID, UserID: v.userID})
		if errors.Is(err, sql.ErrNoRows) {
			return apperr.New(apperr.NotFound, "No such notebook.")
		}
		if err != nil {
			return err
		}
		if m.ResetSeq != v.resetSeq || authz.Role(m.Role) != v.role {
			return accessChanged()
		}
	}
	if landed, err := s.landWord(ctx, q, tx, v, notebookID, op, now, res); err != nil || landed {
		*changed = landed
		return err
	}
	if n, err := q.RecordAppliedOp(ctx, sqlitedb.RecordAppliedOpParams{OpID: op.OpID, NotebookID: notebookID, Now: now}); err != nil {
		return err
	} else if n == 0 {
		res.Status = "duplicate"
		return nil
	}
	r, err := loadRow(ctx, tx, d.Dialect, e, op.ID)
	if err != nil {
		return err
	}
	before, err := scopeOf(ctx, tx, d.Dialect, e, r)
	if err != nil {
		return err
	}
	taken := false
	if _, may := keptFields[e.name]; may && (!r.exists || e.name == "note_attachment") {
		// A purge left it for a picture's sake, or it is that picture: it is gone, as any
		// other that a purge took, and the device keeps what it wrote there.
		there, err := loadLeft(ctx, tx, d.Dialect, e, op.ID)
		if err != nil {
			return err
		}
		gone, err := isLeft(ctx, tx, d.Dialect, e, there)
		if err != nil {
			return err
		}
		if gone {
			taken, before, r = true, members, noRow(op.ID)
		}
	}
	if op.synced() && makesDaily(e, op, notebookID, v.userID) {
		gone := r.exists && r.notebookID != notebookID
		if !r.exists {
			if gone, err = isGoneDay(ctx, tx, d.Dialect, r.id); err != nil {
				return err
			}
		}
		if gone {
			return usedUp()
		}
	}
	// An ID that Preston works out can be worked out by others too, to ask whether the row is
	// there: in another notebook it is answered as one that is not.
	elsewhere := r.exists && r.notebookID != notebookID && ids.IsHashed(r.id) && !op.trusted && !op.derived && !op.serverID
	if elsewhere || r.exists && (e.privateTo != "" || r.notebookID == notebookID) && !v.sees(before) {
		// Nobody is to learn what is in a list of someone else's, or a
		// subnotebook they are not in, where the ID of a word can be worked out to ask
		// for it: the op goes as it would on a row that is not there, until
		// it would be saved.
		if op.synced() && makesDaily(e, op, notebookID, v.userID) {
			// It is worked out from who they are, and so no news to them: the note of their
			// day that someone moved out of their sight.
			return usedUp()
		}
		taken, before = true, members
		r = noRow(op.ID)
	}
	if op.rest != nil {
		// Its condition, the fields a new row is given, and its HLC.
		if err := s.prepareREST(ctx, tx, d.Dialect, v, e, r, &op, notebookID, now); err != nil {
			return err
		}
	}
	if r.exists && r.notebookID != notebookID {
		return reject("That ID belongs to something else.")
	}
	if !r.exists && e.serverCreated && !op.trusted {
		if op.synced() {
			return goneRefusal() // no device tries to make one
		}
		return refuse(apperr.Forbidden, "", "A new %s can only be made by the server.", e.name)
	}
	previous := maps.Clone(r.values)
	lockedAtClock := r.clocks["locked_at"]
	checkedOutAtClock := r.clocks["checked_out_at"]

	// Merge: a field is taken only if this op is newer than the write
	// that set it. Older fields are dropped quietly; the client gets
	// the newer value from its next pull.
	// news are the accepted fields whose value changed: what the history
	// and the watcher hear of.
	var accepted, news []string
	clock := overAhead(op, r.clocks, now)
	starts := startsField(e, op)
	for name, raw := range op.Fields {
		f := e.field(name)
		if f == nil {
			return refuse(apperr.Invalid, name, "%s has no field %q.", e.name, name)
		}
		val, err := decode(f, raw)
		if err != nil {
			rej := &rejection{msg: fmt.Sprintf("%s: %v", name, err), kind: apperr.Invalid, field: name}
			if bad := badUpdate(""); errors.As(err, &bad) {
				rej.code = RefusedCode
			}
			return rej
		}
		if f.serverSet && !op.trusted {
			return refuse(apperr.Forbidden, name, "%s is set by the server.", name)
		}
		if err := checkRowOfDoc(e, name, val, op); err != nil {
			return err
		}
		if f.kind == kSelf && val != nil && val != v.self(e, f) {
			return refuse(apperr.Forbidden, name, "%s must be you.", name)
		}
		// A REST write that sets a field to what it holds already is still
		// the newest word on it, so a device's older edit made offline
		// cannot undo it later: the field is stamped and logged, though
		// it is no news for the history. A field fixed at creation has
		// nothing to race, and is left alone.
		same := op.rest != nil && r.exists && sameValue(r.values[name], val)
		if same && f.immutable {
			continue
		}
		if was, given := op.Was[name]; given && f.list && r.exists {
			most := 0
			if e.name == "note" && name == "tags" && op.Fields["template_id"] != nil {
				most = maxTags // the template is taken whether or not all of its tags fit
			}
			merged, left, err := mergedList(f, r.values[name], val, was, most, r.clocks, op, now)
			if err != nil {
				return refuse(apperr.Invalid, name, "%s: %v", name, err)
			}
			if left > 0 {
				res.Message = tagsLeftOut(left)
			}
			newer := isNewer(op.HLC, r.clocks[name], now)
			if !newer && sameList(merged, r.values[name]) {
				continue
			}
			// As the op has it, it is set as any field is, below. Else the device that sent
			// it is to take what came of it.
			if !newer || !sameList(merged, val) {
				setParts(r.clocks, name, r.values[name], merged, op.HLC)
				r.clocks[name] = max(clock, r.clocks[name])
				correct(r, previous, op, name, merged, &accepted, &news)
				continue
			}
		}
		if was, given := op.Was[name]; given && r.exists {
			var own *[2]int
			if at, typed := op.Own[name]; typed {
				own = &at
			}
			merged, ok := mergedWords(wordsIn(e, f, r), f, r.values[name], val, was, own)
			newer := isNewer(op.HLC, r.clocks[name], now)
			switch {
			case ok && merged == r.values[name] && !newer:
				continue
			case ok && (merged != val || !newer):
				r.clocks[name] = max(clock, r.clocks[name])
				correct(r, previous, op, name, merged, &accepted, &news)
				continue
			}
		}
		hlc, clock := op.HLC, clock
		if starts && name != "deleted_at" {
			hlc = startClock(op.HLC)
			clock = hlc
		}
		switch {
		case r.exists && f.immutable && r.values[name] != val:
			return refuse(apperr.Invalid, name, "%s cannot be changed after it is set.", name)
		case !isNewer(hlc, r.clocks[name], now):
			continue
		}
		if f.list {
			setParts(r.clocks, name, r.values[name], val, clock)
		}
		r.values[name] = val
		r.clocks[name] = clock
		accepted = append(accepted, name)
		if !same {
			news = append(news, name)
		}
	}
	wakeField(e, r, previous, op, &accepted, &news)
	if e.name == "note" {
		fillLockedAt(r, previous, lockedAtClock, op, &accepted)
		news = slices.DeleteFunc(news, func(name string) bool { return name == "locked_at" && !slices.Contains(accepted, name) })
	}
	if e.name == "file" {
		fillHeldAt(r, previous, checkedOutAtClock, op, &accepted, "checked_out_by", "checked_out_at")
		news = slices.DeleteFunc(news, func(name string) bool { return name == "checked_out_at" && !slices.Contains(accepted, name) })
	}
	if !r.exists {
		for _, f := range e.fields {
			if _, given := op.Fields[f.name]; f.required && !given {
				if op.synced() {
					// It is gone for good: a device making a row sends all of it.
					return goneRefusal()
				}
				return refuse(apperr.Invalid, f.name, "A new %s needs %s.", e.name, f.name)
			}
		}
		r.notebookID = notebookID
	}
	if len(accepted) == 0 {
		// Nothing newer, so nothing changes.
		return nil
	}
	if e.name == "note" {
		err := s.settleNote(ctx, tx, v, r, previous, op, notebookID, &accepted, &news)
		if err != nil && !s.staysPut(e, r, previous, &op, &accepted, &news, err) {
			return err
		}
	}
	if err := keepUnlessBlank(ctx, tx, d.Dialect, e, r, previous, op, &accepted, &news); err != nil {
		return err
	}
	if !r.exists {
		// What the server alone sets starts out as it is by default, and is
		// logged with the rest: a device knows of the row only what it hears.
		for _, f := range e.fields {
			if _, given := op.Fields[f.name]; f.serverSet && f.def != nil && !given {
				r.values[f.name], r.clocks[f.name] = f.def, op.HLC
				accepted, news = append(accepted, f.name), append(news, f.name)
			}
		}
	}
	if e.name == "subnotebook" {
		v.ownNew(r, op, &accepted, &news)
		if err := s.keepDailyPrivate(ctx, tx, v, r, op, notebookID, &accepted, &news); err != nil {
			return err
		}
	}
	// Who may write it comes first: a refusal after looking at what the
	// row names (does that note exist, what is it called) would tell
	// someone about rows they cannot see.
	after, err := scopeOf(ctx, tx, d.Dialect, e, r)
	if err != nil {
		return err
	}
	hidden, err := s.namesHidden(ctx, tx, v, e, r, accepted, notebookID)
	if err != nil {
		return err
	}
	if hidden != nil && hidden.name == e.parent && op.synced() {
		// What it hangs off is gone, or was moved out of their sight.
		return goneRefusal()
	}
	// What is wrong with the op by itself is told to a member before what it
	// names, which may be a row they are not to know of: they hear the same
	// as for one that is not there.
	wellMade := func() error {
		if r.exists {
			return nil
		}
		if err := checkOneList(e, r); err != nil {
			return err
		}
		return checkNewID(e, r, notebookID, v.userID, !op.trusted && !op.derived && !op.serverID)
	}
	if hidden != nil && v.inNotebook() {
		if err := wellMade(); err != nil {
			return err
		}
	}
	if err := v.mayWrite(e, r, previous, before, after, hidden, accepted); err != nil {
		return err
	}
	if err := wellMade(); err != nil {
		return err
	}
	if err := s.landRefs(ctx, tx, v, e, r, previous, op, notebookID, &accepted, &news); err != nil {
		return err
	}
	if err := checkLock(ctx, tx, d.Dialect, e, r, previous, accepted, op); err != nil {
		return err
	}
	if err := checkCheckout(ctx, q, tx, d.Dialect, v, e, r, previous, accepted, op, now); err != nil {
		return err
	}
	if err := s.placeNew(ctx, tx, v, e, r, &op, notebookID); err != nil {
		return err
	}
	err = s.checkRefs(ctx, tx, v, e, r, previous, accepted, notebookID)
	if s.staysPut(e, r, previous, &op, &accepted, &news, err) {
		after = before
		err = s.checkRefs(ctx, tx, v, e, r, previous, accepted, notebookID)
	}
	if err != nil {
		return err
	}
	if e.owner != "" && r.exists && r.values[e.owner] != nil && !v.is(r.values[e.owner]) {
		onlyDeleting := len(accepted) == 1 && accepted[0] == "deleted_at"
		if !onlyDeleting || !v.mayDeleteOthers(after) {
			return refuse(apperr.Forbidden, "", "Only its author can change this %s.", e.label())
		}
	}
	if e.name == "note_thread" && r.exists && r.values["deleted_at"] != nil && slices.Contains(accepted, "deleted_at") && !v.mayDeleteOthers(after) {
		// Deleting a thread takes its comments out of sight, and comments are
		// their authors' to delete.
		var others int
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM note_comments WHERE thread_id = ? AND author_id NOT IN (?, ?) AND deleted_at IS NULL"), r.id, v.actor, v.undoes).Scan(&others); err != nil {
			return err
		}
		if others > 0 {
			return refuse(apperr.Forbidden, "", "This thread holds other people's comments, so only the subnotebook's owner, or the notebook's owners and admins, can delete it.")
		}
	}
	if err := checkDocRoom(ctx, tx, d.Dialect, e, r, previous, op); err != nil {
		return err
	}
	if taken {
		return reject("That ID belongs to something else.")
	}
	// Moving a note that is in the trash is not writing in it: the days it has
	// left there go on.
	touched := now
	if e.name == "note" && previous["deleted_at"] != nil && r.values["deleted_at"] != nil &&
		!slices.ContainsFunc(accepted, func(name string) bool { return !slices.Contains(placeFields, name) }) {
		touched = time.Time{}
	}
	isSaid := slices.ContainsFunc(news, func(name string) bool { return !slices.Contains(besideFields, name) })
	if e.name == "note" && isSaid && !touched.IsZero() {
		nowChangedBy(v.actor, r, clock, op.derived, &accepted)
	}
	nothing, err := wereNothing(ctx, tx, d.Dialect, e, r)
	if err != nil {
		return err
	}
	if err := saveRow(ctx, tx, d.Dialect, e, r, accepted, touched); err != nil {
		return err
	}
	if e.name == "note_field" && len(news) > 0 {
		if err := s.fieldChangedBy(ctx, q, tx, v.actor, notebookID, r, op.HLC, after, now); err != nil {
			return err
		}
	}
	switch {
	case !r.exists || before == after:
	case e.name == "note":
		if err := logMove(ctx, q, v.actor, notebookID, r.id, before, after, now); err != nil {
			return err
		}
		res.moved = append(res.moved, movedNote{r.id, after})
	default:
		reset, err := resetAcross(ctx, q, notebookID, before, after)
		if err != nil {
			return err
		}
		res.reset = append(res.reset, reset...)
	}
	*changed, *created = true, !r.exists
	if clock != op.HLC && !op.derived {
		took := func(name string) bool { return r.clocks[name] == clock }
		if !slices.ContainsFunc(slices.Collect(maps.Keys(op.Fields)), func(name string) bool { return !took(name) }) {
			res.HLC = clock
		}
	}
	if err := logChange(ctx, q, v.actor, notebookID, e, r, accepted, after, now); err != nil {
		return err
	}
	if e.name == "note" && r.exists && (previous["subnotebook_id"] != r.values["subnotebook_id"] || previous["unfiled_by"] != r.values["unfiled_by"]) {
		along, err := s.takeAlong(ctx, q, tx, v, notebookID, r, op.HLC, now)
		if err != nil {
			return err
		}
		res.moved = append(res.moved, along...)
	}
	var along []string
	for _, m := range res.moved {
		if m.id != r.id {
			along = append(along, m.id)
		}
	}
	if s.watch != nil && len(news) > 0 {
		_, filed := after.subnotebook()
		if err := s.watch.Applied(ctx, q, Applied{
			Entity: e.name, ID: r.id, NotebookID: notebookID, ActorID: v.actor, Created: !r.exists,
			Accepted: news, Values: maps.Clone(r.values), Before: previous, Unfiled: !filed && after != members && after != everyone, Along: along, At: now, Clock: hlcTime(op.HLC),
			Via: viaOf(ctx), FromDoc: op.derived,
			Fields: func() map[string]any { return r.snapshot(e).Fields },
		}); err != nil {
			return err
		}
	}
	if err := s.afterApply(ctx, q, tx, v, notebookID, e, r, accepted, news, previous, !r.exists, op, now); err != nil {
		return err
	}
	for _, id := range nothing {
		if err := s.wake(ctx, q, tx, v.actor, notebookID, id, op.HLC, after, now); err != nil {
			return err
		}
	}
	if op.derived {
		return nil
	}
	if e.name == "note" {
		if ev, ok := eventOf(notebookID, r, previous); ok {
			res.events = append(res.events, ev)
		}
	}
	return s.remember(ctx, tx, v, e, r, previous, accepted, now)
}

// follow sets fields on a row as part of what an op of hlc did to another,
// and logs it for the row's scope. It is as if the op had done it: a later
// change of the row, made on a device before this one reached the server,
// still wins. A row in the trash keeps its time there.
func (s *Service) follow(ctx context.Context, q store.Queries, tx *sql.Tx, actor, notebookID string, e *entity, id, hlc string, fields map[string]any, in scope, now time.Time) error {
	return s.followAt(ctx, q, tx, actor, notebookID, e, id, hlc, fields, in, now, "CASE WHEN deleted_at IS NULL THEN ? ELSE updated_at END")
}

// followKeepingTime is follow for what is not a change to the row itself: it
// was last written when it was.
func (s *Service) followKeepingTime(ctx context.Context, q store.Queries, tx *sql.Tx, actor, notebookID string, e *entity, id, hlc string, fields map[string]any, in scope, now time.Time) error {
	return s.followAt(ctx, q, tx, actor, notebookID, e, id, hlc, fields, in, now, "updated_at")
}

func (s *Service) followAt(ctx context.Context, q store.Queries, tx *sql.Tx, actor, notebookID string, e *entity, id, hlc string, fields map[string]any, in scope, now time.Time, updated string) error {
	d := s.st.DB()
	var raw string
	noteID := sql.NullString{String: id, Valid: e.name == "note"}
	into, cols := []any{&raw}, "clocks"
	if e.parentEntity == "note" {
		into, cols = append(into, &noteID), cols+", "+e.parent
	}
	if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT "+cols+" FROM "+e.table+" WHERE id = ?"), id).Scan(into...); err != nil {
		return err
	}
	r := &row{id: id, notebookID: notebookID, values: fields, clocks: map[string]string{}}
	if err := json.Unmarshal([]byte(raw), &r.clocks); err != nil {
		return err
	}
	var sets []string
	var args []any
	names := slices.Sorted(maps.Keys(fields))
	for _, name := range names {
		r.clocks[name] = clockAfter(hlc, r.clocks[name])
		sets = append(sets, name+" = ?")
		args = append(args, fields[name])
	}
	clocks, err := json.Marshal(r.clocks)
	if err != nil {
		return err
	}
	args = append(args, string(clocks))
	if strings.Contains(updated, "?") {
		args = append(args, now)
	}
	if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE "+e.table+" SET "+strings.Join(sets, ", ")+
		", clocks = ?, updated_at = "+updated+" WHERE id = ?"), append(args, id)...); err != nil {
		return err
	}
	return logSet(ctx, q, actor, notebookID, e, r, names, in, noteID, now)
}

// logChange numbers a change to some of a row's fields and puts it in the
// notebook's log, under the row's scope.
func logChange(ctx context.Context, q store.Queries, actor, notebookID string, e *entity, r *row, names []string, in scope, now time.Time) error {
	return logSet(ctx, q, actor, notebookID, e, r, names, in, noteOf(e, r), now)
}

// logSet is logChange for a row that may not say itself which note it is on.
func logSet(ctx context.Context, q store.Queries, actor, notebookID string, e *entity, r *row, names []string, in scope, noteID sql.NullString, now time.Time) error {
	seq, err := q.BumpChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	data := changeData{Fields: map[string]any{}, Clocks: map[string]string{}}
	for _, name := range names {
		data.Fields[name] = jsonValue(r.values[name])
		data.Clocks[name] = r.clocks[name]
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	return q.InsertChange(ctx, sqlitedb.InsertChangeParams{
		NotebookID: notebookID, Seq: seq, Entity: e.name, EntityID: r.id,
		Scope: in.null(), NoteID: noteID, Data: string(raw), ActorID: actor, Now: now,
	})
}

// noteOf is the note a row is or hangs off, as the log keeps it.
func noteOf(e *entity, r *row) sql.NullString {
	id := r.id
	if e.name != "note" {
		if e.parentEntity != "note" {
			return sql.NullString{}
		}
		id, _ = r.values[e.parent].(string)
	}
	return sql.NullString{String: id, Valid: id != ""}
}

// checkRefs makes sure every reference set by the op points at a row in
// the same notebook, and that a row keeps to its kind's own rules: a tree's
// shape, a drawing's room.
func (s *Service) checkRefs(ctx context.Context, tx *sql.Tx, v *viewer, e *entity, r *row, previous map[string]any, accepted []string, notebookID string) error {
	d := s.st.DB()
	for _, name := range accepted {
		f := e.field(name)
		if f.kind != kRef || r.values[name] == nil {
			continue
		}
		target, err := loadRow(ctx, tx, d.Dialect, entities[f.ref], r.values[name].(string))
		if err != nil {
			return err
		}
		if !target.exists || target.notebookID != notebookID {
			return missingRef(e, f)
		}
		// To someone who cannot see a row, it does not exist either: the
		// messages after this (a folder's parent in another subnotebook)
		// would say it does.
		in, err := scopeOf(ctx, tx, d.Dialect, entities[f.ref], target)
		if err != nil {
			return err
		}
		if !v.sees(in) {
			return missingRef(e, f)
		}
	}
	switch e.name {
	case "note":
		return s.checkNote(ctx, tx, r, accepted)
	case "note_template":
		return s.checkNoteTemplate(ctx, tx, r, previous, accepted, notebookID)
	case "note_field":
		return s.checkNoteField(ctx, tx, v, r, accepted, notebookID)
	case "folder":
		return s.checkFolder(ctx, tx, r, accepted, notebookID)
	case "file":
		return s.checkFileFolder(ctx, tx, r, accepted)
	case "drawing_shape":
		return s.checkShape(ctx, tx, r, accepted)
	case "note_comment":
		if r.exists {
			return nil
		}
		// A thread's comments are on its note, whose subnotebook says who sees them.
		thread, err := loadRow(ctx, tx, d.Dialect, entities["note_thread"], r.values["thread_id"].(string))
		if err != nil {
			return err
		}
		if thread.values["note_id"] != r.values["note_id"] {
			return refuse(apperr.Invalid, "thread_id", "A comment must be on its thread's note.")
		}
	case "note_drawing":
		if r.exists {
			return nil
		}
		var n int
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM note_drawings WHERE note_id = ? AND deleted_at IS NULL"), r.values["note_id"]).Scan(&n); err != nil {
			return err
		}
		if n >= maxNoteDrawings {
			return refuse(apperr.Invalid, "", "A note holds %d drawings at most.", maxNoteDrawings)
		}
	case "notebook_theme":
		if r.values["deleted_at"] != nil || r.exists && !slices.Contains(accepted, "deleted_at") {
			return nil
		}
		var n int
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM notebook_themes WHERE notebook_id = ? AND deleted_at IS NULL AND id <> ?"), notebookID, r.id).Scan(&n); err != nil {
			return err
		}
		if n >= maxNotebookThemes {
			return refuse(apperr.Invalid, "", "A notebook offers %d themes at most. Unpublish one first.", maxNotebookThemes)
		}
	}
	return nil
}

// decodeJSON reads JSON as the shape checks take it, numbers as
// json.Number.
func decodeJSON(b []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, errors.New("must be JSON")
	}
	return v, nil
}

// decode reads one field's JSON value and checks it against the field.
func decode(f *field, raw json.RawMessage) (any, error) {
	if string(raw) == "null" {
		if !f.nullable {
			return nil, errors.New("must not be empty")
		}
		return nil, nil
	}
	switch f.kind {
	case kBool:
		var b bool
		if err := json.Unmarshal(raw, &b); err != nil {
			return nil, errors.New("must be true or false")
		}
		return b, nil
	case kInt:
		var n int64
		if err := json.Unmarshal(raw, &n); err != nil || n < 0 {
			return nil, errors.New("must be a whole number")
		}
		if f.max > 0 && n > int64(f.max) {
			return nil, fmt.Errorf("must be at most %d", f.max)
		}
		return n, nil
	case kJSON:
		// Stored as its compact JSON text, which the limit counts; the app
		// gives it meaning, and shape keeps to what the app can read.
		var compact bytes.Buffer
		if err := json.Compact(&compact, raw); err != nil {
			return nil, errors.New("must be JSON")
		}
		// Compacting keeps the bytes as sent, and Postgres refuses text
		// that isn't UTF-8 (a string field is decoded, which mends it).
		if !utf8.Valid(compact.Bytes()) {
			return nil, errors.New("must be UTF-8 text")
		}
		if f.max > 0 && compact.Len() > f.max {
			return nil, fmt.Errorf("must be at most %d bytes as compact JSON", f.max)
		}
		if f.shape != nil {
			v, err := decodeJSON(compact.Bytes())
			if err != nil {
				return nil, err
			}
			if err := f.shape(v); err != nil {
				return nil, err
			}
		}
		return jsonText(compact.String()), nil
	}
	var str string
	if err := json.Unmarshal(raw, &str); err != nil {
		return nil, errors.New("must be a string")
	}
	switch f.kind {
	case kTime:
		t, err := time.Parse(time.RFC3339Nano, str)
		if err != nil {
			return nil, errors.New("must be an RFC 3339 time")
		}
		return t.UTC().Truncate(time.Microsecond), nil
	case kEnum:
		for _, allowed := range f.enum {
			if str == allowed {
				return str, nil
			}
		}
		return nil, fmt.Errorf("%q is not one of %v", str, f.enum)
	case kRef, kSelf, kUser:
		if !idPattern.MatchString(str) {
			return nil, errors.New("is not a valid ID")
		}
		return str, nil
	}
	if err := f.holds(str); err != nil {
		return nil, err
	}
	return str, nil
}

// holds checks text against what a string or text field may hold.
func (f *field) holds(str string) error {
	// Postgres refuses a NUL in text, and nothing shows one; the app takes
	// them out before it sends an edit.
	if strings.ContainsRune(str, 0) {
		return errors.New("must not hold a NUL character")
	}
	n := utf8.RuneCountInString(str)
	if f.kind == kString && str != trimmed(str) {
		return errors.New("must not start or end with spaces")
	}
	// A title or a name goes into email as it is, where a line break, a
	// bare carriage return above all, could end the message early.
	if f.kind == kString && strings.ContainsAny(str, "\r\n") {
		return errors.New("must be one line")
	}
	if n < f.min {
		return errors.New("must not be empty")
	}
	if f.max > 0 && n > f.max {
		return fmt.Errorf("must be at most %d characters", f.max)
	}
	if f.check != nil {
		return f.check(str)
	}
	return nil
}

func trimmed(s string) string {
	start, end := 0, len(s)
	for start < end && (s[start] == ' ' || s[start] == '\t' || s[start] == '\n') {
		start++
	}
	for end > start && (s[end-1] == ' ' || s[end-1] == '\t' || s[end-1] == '\n') {
		end--
	}
	return s[start:end]
}
