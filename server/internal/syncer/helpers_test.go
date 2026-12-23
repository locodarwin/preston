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

// newProject is a new project's row.
func newProject(name string) map[string]any {
	return map[string]any{"name": name, "description": "", "language": "en-US", "color": "blue", "sort_key": "a0", "archived_at": nil, "deleted_at": nil}
}

// newPage is a page of a project, or with none (nil) one in its maker's own
// Unfiled. push says who made it.
func newPage(project, parent any, title string) map[string]any {
	return map[string]any{"project_id": project, "parent_id": parent, "template_id": nil, "title": title, "body": "", "aliases": []any{},
		"picture_id": nil, "sort_key": "a0", "deleted_at": nil}
}

// signed says who makes each new page and thread among some ops that don't.
func (w *world) signed(role string, ops ...syncer.Op) []syncer.Op {
	for _, o := range ops {
		if _, ok := o.Fields["created_by"]; !ok && o.Entity == "page" && o.Fields["sort_key"] != nil && o.Fields["title"] != nil && o.Fields["aliases"] != nil {
			o.Fields["created_by"] = mustJSON(w.t, w.users[role])
		}
	}
	return ops
}

// topPage is an ID for a page at the top of a project, the same each time,
// for tests to share.
func topPage(of string) string { return uuid.NewSHA1(uuid.NameSpaceOID, []byte(of)).String() }

// membersProject is a project that no guest is in, made the first time it is
// asked for.
func (w *world) membersProject() string {
	w.t.Helper()
	id := uuid.NewSHA1(uuid.NameSpaceURL, []byte(w.ws)).String()
	if w.count("projects", "id = ?", id) == 0 {
		w.all("owner", op("project", id, hlcAt(time.Now().Add(-time.Minute), "a"), newProject("Members only")))
	}
	return id
}

func (w *world) newFolder(role string, project any, name string) map[string]any {
	return map[string]any{"project_id": project, "parent_id": nil, "name": name, "made_by": w.users[role], "deleted_at": nil}
}

// project makes a project as the owner, a little in the past, so edits a
// test makes now are newer.
func (w *world) project(name string) string {
	w.t.Helper()
	id := uuid.NewString()
	w.all("owner", op("project", id, hlcAt(time.Now().Add(-time.Minute), "a"), newProject(name)))
	return id
}

// pairID is the ID the row for a file on a page gets on every device: a
// hash of the two IDs, so adding the same one twice makes one row.
func pairID(a, b string) string { return ids.Pair(a, b) }

// sees is what a person's device holds after loading the library, by ID.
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

// seq is the library's change number.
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

func fieldOn(page string, field any, name, kind, value string) map[string]any {
	return map[string]any{"page_id": page, "field_id": field, "name": name, "kind": kind, "value": value, "sort_key": "a0", "deleted_at": nil}
}

func typed(t *testing.T, page string, client uint64, text string) map[string]any {
	t.Helper()
	return pageRow(page, edit(t, client, text))
}

// wordIn is a word for one list: owner names the field that says whose.
func wordIn(owner, id, word string, ignored bool) map[string]any {
	return merge(map[string]any{"user_id": nil, "project_id": nil, "word": word, "ignored": ignored, "deleted_at": nil}, map[string]any{owner: id})
}

// threadOn is a thread on a page and its first comment.
func threadOn(user, page, thread, comment, text, hlc string) []syncer.Op {
	return []syncer.Op{
		op("page_thread", thread, hlc, map[string]any{"page_id": page, "created_by": user, "quote": "", "anchor": "", "resolved_at": nil, "deleted_at": nil}),
		op("page_comment", comment, hlc, map[string]any{"page_id": page, "thread_id": thread, "author_id": user, "body": text, "deleted_at": nil}),
	}
}

// joins puts someone new in the library, with a library of their own.
func (w *world) joins(role, as string) {
	w.t.Helper()
	ctx, now := context.Background(), store.Now()
	id := uuid.NewString()
	must(w.t, w.st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: id, Email: role + "-" + id[:8] + "@example.com", Name: role, Now: now}))
	must(w.t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: w.ws, UserID: id, Role: as, Now: now}))
	w.users[role] = id
	own := "own-" + id
	must(w.t, w.st.CreateLibrary(ctx, sqlitedb.CreateLibraryParams{ID: own, Name: "My Notebook", Slug: own, IsPersonal: true, Now: now}))
	must(w.t, w.st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: own, UserID: id, Role: "owner", Now: now}))
}

// personal is the library of someone's own that joins made.
func (w *world) personal(role string) string { return "own-" + w.users[role] }

// in is the same people looking at another library.
func (w *world) in(library string) *world {
	c := *w
	c.ws = library
	return &c
}

// gives gives someone a role in a project, or with "" takes it away, as
// accounts does: with a reset of their copy in one transaction.
func (w *world) gives(role, project, as string) {
	w.t.Helper()
	ctx := context.Background()
	must(w.t, w.st.InTx(ctx, func(q store.Queries) error {
		var err error
		if as != "" {
			err = q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: project, UserID: w.users[role], Role: as, Now: store.Now()})
		} else {
			_, err = q.DeleteProjectPerson(ctx, sqlitedb.DeleteProjectPersonParams{ProjectID: project, UserID: w.users[role]})
		}
		if err != nil {
			return err
		}
		return store.ResetMember(ctx, q, w.ws, w.users[role])
	}))
}

// share gives the guest a project to edit, or takes it away.
func (w *world) share(project string, on bool) {
	w.t.Helper()
	w.gives("guest", project, map[bool]string{true: "editor"}[on])
}

// tree is a project shared with the guest that holds a page with a page under
// it, and on the page a field, some text and a comment.
type tree struct {
	*world
	now                             time.Time
	project                         string
	page, under, field, thread, say string
}

func (s *tree) at(second int, node string) string {
	return hlcAt(s.now.Add(time.Duration(second)*time.Second), node)
}

func newTree(t *testing.T, d *db.DB) *tree {
	t.Helper()
	s := &tree{world: newWorld(t, d), now: time.Now()}
	s.project = s.world.project("The lighthouse")
	s.page, s.under, s.thread, s.say = uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	s.field = syncer.PageFieldID(s.page, "home")
	s.all("owner",
		op("page", s.page, s.at(0, "a"), newPage(s.project, nil, "Korrin")),
		op("page", s.under, s.at(0, "a"), newPage(s.project, s.page, "Her brother")),
		op("page_field", s.field, s.at(0, "a"), fieldOn(s.page, "home", "Home", "short_text", "The mainland")),
		op("page_update", uuid.NewString(), s.at(0, "a"), typed(t, s.page, 41, "Keeper of the light.")),
	)
	s.all("owner", threadOn(s.users["owner"], s.page, s.thread, s.say, "Older than this?", s.at(0, "a"))...)
	s.share(s.project, true)
	return s
}

func newRand(seed uint64) *rand.Rand { return rand.New(rand.NewPCG(seed, 1)) }
