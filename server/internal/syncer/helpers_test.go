package syncer_test

import (
	"context"
	"encoding/json"
	"maps"
	"math/rand/v2"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// newSubnotebook is a new subnotebook's row.
func newSubnotebook(name string) map[string]any {
	return map[string]any{"name": name, "description": "", "language": "en-US", "color": "blue", "sort_key": "a0", "archived_at": nil, "deleted_at": nil}
}

// newNote is a note of a subnotebook, or with none (nil) one in its maker's own
// Unfiled. push says who made it.
func newNote(subnotebook, parent any, title string) map[string]any {
	return map[string]any{"subnotebook_id": subnotebook, "parent_id": parent, "template_id": nil, "title": title, "body": "", "aliases": []any{},
		"picture_id": nil, "sort_key": "a0", "deleted_at": nil}
}

// signed says who makes each new note and thread among some ops that don't.
func (w *world) signed(role string, ops ...syncer.Op) []syncer.Op {
	for _, o := range ops {
		if _, ok := o.Fields["created_by"]; !ok && o.Entity == "note" && o.Fields["sort_key"] != nil && o.Fields["title"] != nil && o.Fields["aliases"] != nil {
			o.Fields["created_by"] = mustJSON(w.t, w.users[role])
		}
	}
	return ops
}

// topNote is an ID for a note at the top of a subnotebook, the same each time,
// for tests to share.
func topNote(of string) string { return uuid.NewSHA1(uuid.NameSpaceOID, []byte(of)).String() }

// membersSubnotebook is a subnotebook that no guest is in, made the first time it is
// asked for.
func (w *world) membersSubnotebook() string {
	w.t.Helper()
	id := uuid.NewSHA1(uuid.NameSpaceURL, []byte(w.ws)).String()
	if w.count("subnotebooks", "id = ?", id) == 0 {
		w.all("owner", op("subnotebook", id, hlcAt(time.Now().Add(-time.Minute), "a"), newSubnotebook("Members only")))
	}
	return id
}

func (w *world) newFolder(role string, subnotebook any, name string) map[string]any {
	return map[string]any{"subnotebook_id": subnotebook, "parent_id": nil, "name": name, "made_by": w.users[role], "deleted_at": nil}
}

// subnotebook makes a subnotebook as the owner, a little in the past, so edits a
// test makes now are newer.
func (w *world) subnotebook(name string) string {
	w.t.Helper()
	id := uuid.NewString()
	w.all("owner", op("subnotebook", id, hlcAt(time.Now().Add(-time.Minute), "a"), newSubnotebook(name)))
	return id
}

// pairID is the ID the row for a file on a note gets on every device: a
// hash of the two IDs, so adding the same one twice makes one row.
func pairID(a, b string) string { return ids.Pair(a, b) }

// sees is what a person's device holds after loading the notebook, by ID.
func (w *world) sees(role string) map[string]map[string]any {
	w.t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users[role], w.ws)
	must(w.t, err)
	out := map[string]map[string]any{}
	for _, r := range snap.Rows {
		out[r.ID] = r.Fields
	}
	return out
}

// seq is the notebook's change number.
func (w *world) seq() int64 {
	w.t.Helper()
	seq, err := w.st.GetChangeSeq(context.Background(), w.ws)
	must(w.t, err)
	return seq
}

// pulled is what a person's device is told after a change number, as text to
// look for words in, or "reset" where it must load everything again.
func (w *world) pulled(role string, after int64) string {
	w.t.Helper()
	changes, err := w.svc.Pull(context.Background(), w.users[role], w.ws, after)
	if apperr.KindOf(err) == apperr.Gone {
		return "reset"
	}
	must(w.t, err)
	return string(mustJSON(w.t, changes.Changes))
}

// all pushes ops that must each be taken.
func (w *world) all(role string, ops ...syncer.Op) {
	w.t.Helper()
	for i, res := range w.push(role, ops...) {
		if res.Status != "applied" {
			w.t.Fatalf("%s %s: %s (%s)", ops[i].Entity, ops[i].ID, res.Status, res.Message)
		}
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	must(t, err)
	return raw
}

func merge(a, b map[string]any) map[string]any {
	maps.Copy(a, b)
	return a
}

func fieldOn(note string, field any, name, kind, value string) map[string]any {
	return map[string]any{"note_id": note, "field_id": field, "name": name, "kind": kind, "value": value, "sort_key": "a0", "deleted_at": nil}
}

func typed(t *testing.T, note string, client uint64, text string) map[string]any {
	t.Helper()
	return noteRow(note, edit(t, client, text))
}

// wordIn is a word for one list: owner names the field that says whose.
func wordIn(owner, id, word string, ignored bool) map[string]any {
	return merge(map[string]any{"user_id": nil, "subnotebook_id": nil, "word": word, "ignored": ignored, "deleted_at": nil}, map[string]any{owner: id})
}

// threadOn is a thread on a note and its first comment.
func threadOn(user, note, thread, comment, text, hlc string) []syncer.Op {
	return []syncer.Op{
		op("note_thread", thread, hlc, map[string]any{"note_id": note, "created_by": user, "quote": "", "anchor": "", "resolved_at": nil, "deleted_at": nil}),
		op("note_comment", comment, hlc, map[string]any{"note_id": note, "thread_id": thread, "author_id": user, "body": text, "deleted_at": nil}),
	}
}

// joins puts someone new in the notebook, with a notebook of their own.
func (w *world) joins(role, as string) {
	w.t.Helper()
	ctx, now := context.Background(), store.Now()
	id := uuid.NewString()
	must(w.t, w.st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: id, Email: role + "-" + id[:8] + "@example.com", Name: role, Now: now}))
	must(w.t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: w.ws, UserID: id, Role: as, Now: now}))
	w.users[role] = id
	own := "own-" + id
	must(w.t, w.st.CreateNotebook(ctx, sqlitedb.CreateNotebookParams{ID: own, Name: "My Notebook", Slug: own, IsPersonal: true, Now: now}))
	must(w.t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: own, UserID: id, Role: "owner", Now: now}))
}

// personal is the notebook of someone's own that joins made.
func (w *world) personal(role string) string { return "own-" + w.users[role] }

// in is the same people looking at another notebook.
func (w *world) in(notebook string) *world {
	c := *w
	c.ws = notebook
	return &c
}

// gives gives someone a role in a subnotebook, or with "" takes it away, as
// accounts does: with a reset of their copy in one transaction.
func (w *world) gives(role, subnotebook, as string) {
	w.t.Helper()
	ctx := context.Background()
	must(w.t, w.st.InTx(ctx, func(q store.Queries) error {
		var err error
		if as != "" {
			err = q.PutSubnotebookPerson(ctx, sqlitedb.PutSubnotebookPersonParams{SubnotebookID: subnotebook, UserID: w.users[role], Role: as, Now: store.Now()})
		} else {
			_, err = q.DeleteSubnotebookPerson(ctx, sqlitedb.DeleteSubnotebookPersonParams{SubnotebookID: subnotebook, UserID: w.users[role]})
		}
		if err != nil {
			return err
		}
		return store.ResetMember(ctx, q, w.ws, w.users[role])
	}))
}

// share gives the guest a subnotebook to edit, or takes it away.
func (w *world) share(subnotebook string, on bool) {
	w.t.Helper()
	w.gives("guest", subnotebook, map[bool]string{true: "editor"}[on])
}

// tree is a subnotebook shared with the guest that holds a note with a note under
// it, and on the note a field, some text and a comment.
type tree struct {
	*world
	now                             time.Time
	subnotebook                     string
	note, under, field, thread, say string
}

func (s *tree) at(second int, node string) string {
	return hlcAt(s.now.Add(time.Duration(second)*time.Second), node)
}

func newTree(t *testing.T, d *db.DB) *tree {
	t.Helper()
	s := &tree{world: newWorld(t, d), now: time.Now()}
	s.subnotebook = s.world.subnotebook("The lighthouse")
	s.note, s.under, s.thread, s.say = uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	s.field = syncer.NoteFieldID(s.note, "home")
	s.all("owner",
		op("note", s.note, s.at(0, "a"), newNote(s.subnotebook, nil, "Korrin")),
		op("note", s.under, s.at(0, "a"), newNote(s.subnotebook, s.note, "Her brother")),
		op("note_field", s.field, s.at(0, "a"), fieldOn(s.note, "home", "Home", "short_text", "The mainland")),
		op("note_update", uuid.NewString(), s.at(0, "a"), typed(t, s.note, 41, "Keeper of the light.")),
	)
	s.all("owner", threadOn(s.users["owner"], s.note, s.thread, s.say, "Older than this?", s.at(0, "a"))...)
	s.share(s.subnotebook, true)
	return s
}

func newRand(seed uint64) *rand.Rand { return rand.New(rand.NewPCG(seed, 1)) }
