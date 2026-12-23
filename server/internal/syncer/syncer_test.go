package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// world is a notebook with members, on a fresh database.
type world struct {
	t     *testing.T
	st    *store.Store
	svc   *syncer.Service
	ws    string
	users map[string]string // role -> user ID
}

func newWorld(t *testing.T, d *db.DB) *world {
	t.Helper()
	ctx := context.Background()
	st := store.New(d)
	w := &world{t: t, st: st, svc: syncer.New(st, slog.New(slog.NewTextHandler(io.Discard, nil)), nil), ws: uuid.NewString(), users: map[string]string{}}
	now := store.Now()
	must(t, st.CreateNotebook(ctx, sqlitedb.CreateNotebookParams{ID: w.ws, Name: "Team", Slug: "team-" + w.ws[:8], Now: now}))
	for _, role := range []string{"owner", "member", "guest"} {
		id := uuid.NewString()
		must(t, st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: id, Email: role + "-" + id[:8] + "@example.com", Name: role, Now: now}))
		must(t, st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{NotebookID: w.ws, UserID: id, Role: role, Now: now}))
		w.users[role] = id
	}
	return w
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// clock is a hybrid logical clock, the same rules as the browser's.
type clock struct {
	node    string
	ms      int64
	counter int
}

func (c *clock) tick(now int64) string {
	if now > c.ms {
		c.ms, c.counter = now, 0
	} else {
		c.counter++
	}
	return c.String()
}

func (c *clock) observe(h string) {
	ms, _ := strconv.ParseInt(h[:13], 10, 64)
	n, _ := strconv.ParseInt(h[14:18], 16, 64)
	if ms > c.ms || (ms == c.ms && int(n) > c.counter) {
		c.ms, c.counter = ms, int(n)
	}
}

func (c *clock) String() string { return fmt.Sprintf("%013d-%04x-%s", c.ms, c.counter, c.node) }

func hlcAt(t time.Time, node string) string {
	return fmt.Sprintf("%013d-%04x-%s", t.UnixMilli(), 0, node)
}

// op builds an op from plain values.
func op(entity, id, hlc string, fields map[string]any) syncer.Op {
	raw := map[string]json.RawMessage{}
	for k, v := range fields {
		b, _ := json.Marshal(v)
		raw[k] = b
	}
	return syncer.Op{OpID: uuid.NewString(), Entity: entity, ID: id, HLC: hlc, Fields: raw}
}

func (w *world) push(role string, ops ...syncer.Op) []syncer.Result {
	w.t.Helper()
	res, _, err := w.svc.Push(context.Background(), w.users[role], w.ws, w.signed(role, ops...))
	must(w.t, err)
	return res
}

func wantStatus(t *testing.T, res syncer.Result, status string) {
	t.Helper()
	if res.Status != status {
		t.Fatalf("op %s: status %s (%s), want %s", res.OpID, res.Status, res.Message, status)
	}
}

func TestPushPullBootstrap(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		now := time.Now()
		p, note := uuid.NewString(), uuid.NewString()
		res := w.push("owner",
			op("note_template", uuid.NewString(), hlcAt(now, "a"), map[string]any{"name": "Plant", "sort_key": "a0"}),
			op("subnotebook", p, hlcAt(now, "a"), newSubnotebook("Garden")),
			op("note", note, hlcAt(now, "a"), newNote(p, nil, "Tomatoes")),
		)
		for _, r := range res {
			wantStatus(t, r, "applied")
		}

		snap, err := w.svc.Bootstrap(ctx, w.users["member"], w.ws)
		must(t, err)
		if snap.Seq != 3 || len(snap.Rows) != 3 {
			t.Fatalf("snapshot seq %d with %d rows, want 3 and 3", snap.Seq, len(snap.Rows))
		}
		changes, err := w.svc.Pull(ctx, w.users["member"], w.ws, 1)
		must(t, err)
		if changes.Seq != 3 || len(changes.Changes) != 2 || changes.Changes[1].Fields["title"] != "Tomatoes" {
			t.Fatalf("pull after 1 = %+v", changes)
		}
		_, err = w.svc.Pull(ctx, w.users["member"], w.ws, 99)
		if apperr.KindOf(err) != apperr.Gone {
			t.Fatalf("pull ahead of the server = %v, want Gone", err)
		}
		// No such notebook, or not a member of it, look the same.
		for _, c := range []struct{ user, ws string }{{w.users["member"], uuid.NewString()}, {uuid.NewString(), w.ws}} {
			if _, err := w.svc.Bootstrap(ctx, c.user, c.ws); apperr.KindOf(err) != apperr.NotFound {
				t.Fatalf("bootstrap of %s by %s = %v, want NotFound", c.ws, c.user, err)
			}
			if _, err := w.svc.Pull(ctx, c.user, c.ws, 0); apperr.KindOf(err) != apperr.NotFound {
				t.Fatalf("pull of %s by %s = %v, want NotFound", c.ws, c.user, err)
			}
		}
	})
}

func TestMergeIsPerFieldLastWriterWins(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		now := time.Now()
		p, note := w.subnotebook("Garden"), uuid.NewString()
		wantStatus(t, w.push("owner", op("note", note, hlcAt(now, "a"), newNote(p, nil, "Seeds")))[0], "applied")

		// Two devices edit different fields: both win.
		later := now.Add(time.Second)
		w.push("owner", op("note", note, hlcAt(later, "a"), map[string]any{"title": "From A"}))
		w.push("member", op("note", note, hlcAt(later, "b"), map[string]any{"body": "From B"}))
		// An older edit to the title arrives late and loses, quietly.
		res := w.push("member", op("note", note, hlcAt(now.Add(500*time.Millisecond), "b"), map[string]any{"title": "Stale"}))
		wantStatus(t, res[0], "applied")

		snap, err := w.svc.Bootstrap(ctx, w.users["owner"], w.ws)
		must(t, err)
		got := w.rowFields("note", note)
		if got["title"] != "From A" || got["body"] != "From B" {
			t.Fatalf("merged row = %v", got)
		}
		// The losing write logged nothing. (The write to the body also
		// logged a row of the note's document.)
		if snap.Seq != 5 {
			t.Fatalf("seq = %d, want 5", snap.Seq)
		}
	})
}

// Pushes to one row at once merge in turn: none loses another's
// value or the clock it was written under (on Postgres, where pushes run side by side).
func TestPushesToOneRowAtOnceAllLand(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		note := w.chain(w.subnotebook("Garden"), 1)[0]
		for round := range 6 {
			want := map[string]any{"title": fmt.Sprintf("Title %d", round), "locked_by": nil, "template_id": nil, "deleted_at": nil,
				"sort_key": fmt.Sprintf("a%d", round+1)}
			h := hlcAt(time.Now().Add(time.Duration(round+1)*10*time.Millisecond), "a")
			var wg sync.WaitGroup
			errs := make(chan error, len(want))
			for name, value := range want {
				wg.Go(func() {
					res, _, err := w.svc.Push(ctx, w.users["member"], w.ws, []syncer.Op{op("note", note, h, map[string]any{name: value})})
					if err == nil && res[0].Status != "applied" {
						err = fmt.Errorf("%s: %s", name, res[0].Message)
					}
					errs <- err
				})
			}
			wg.Wait()
			close(errs)
			for err := range errs {
				must(t, err)
			}
			got, err := w.svc.Get(ctx, w.users["owner"], w.ws, "note", note)
			must(t, err)
			for name, value := range want {
				if got.Fields[name] != value || got.Clocks[name] != h {
					t.Fatalf("round %d: %s = %v at %s, want %v at %s", round, name, got.Fields[name], got.Clocks[name], value, h)
				}
			}
		}
	})
}

func TestDuplicatePushChangesNothing(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		o := op("subnotebook", uuid.NewString(), hlcAt(time.Now(), "a"), newSubnotebook("Once"))
		wantStatus(t, w.push("owner", o)[0], "applied")
		wantStatus(t, w.push("owner", o)[0], "duplicate")
	})
}

func TestRejections(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		h := hlcAt(now, "a")
		p1, p2, gone := uuid.NewString(), uuid.NewString(), uuid.NewString()
		note := uuid.NewString()
		w.all("owner",
			op("subnotebook", p1, h, newSubnotebook("One")),
			op("subnotebook", p2, h, newSubnotebook("Two")),
			op("subnotebook", gone, h, merge(newSubnotebook("Dropped"), map[string]any{"deleted_at": now})),
			op("note", note, h, newNote(p1, nil, "Ok")),
		)
		later := hlcAt(now.Add(time.Second), "a")

		cases := map[string]syncer.Op{
			"unknown entity":             op("spaceship", uuid.NewString(), h, map[string]any{}),
			"unknown field":              op("note", note, later, map[string]any{"color": "red"}),
			"a note's name":              op("note", note, later, map[string]any{"name": "Mine"}),
			"empty name":                 op("subnotebook", p1, later, map[string]any{"name": ""}),
			"padded title":               op("note", note, later, map[string]any{"title": " x "}),
			"title too long":             op("note", note, later, map[string]any{"title": strings.Repeat("x", 201)}),
			"bad enum":                   op("subnotebook", p1, later, map[string]any{"color": "mauve"}),
			"bad language":               op("subnotebook", p1, later, map[string]any{"language": "English (US)"}),
			"bad kind":                   op("note_field", uuid.NewString(), later, fieldOn(note, nil, "Mood", "mood", "")),
			"not a flag":                 op("subnotebook", p1, later, map[string]any{"private": "yes"}),
			"private":                    op("subnotebook", p1, later, map[string]any{"private": true}),
			"an owner":                   op("subnotebook", p1, later, map[string]any{"owner_id": w.users["member"]}),
			"missing required":           op("note", uuid.NewString(), later, map[string]any{"subnotebook_id": p1, "created_by": w.users["owner"], "title": "No sort key"}),
			"dangling ref":               op("note", note, later, map[string]any{"parent_id": uuid.NewString()}),
			"no such subnotebook":        op("note", note, later, map[string]any{"subnotebook_id": uuid.NewString()}),
			"a subnotebook in the trash": op("note", note, later, map[string]any{"subnotebook_id": gone}),
			"a note as a subnotebook":    op("note", note, later, map[string]any{"subnotebook_id": note}),
			"another's Unfiled":          op("note", note, later, map[string]any{"subnotebook_id": nil, "unfiled_by": w.users["member"]}),
			"clock from future":          op("note", note, hlcAt(now.Add(time.Hour), "a"), map[string]any{"title": "Later"}),
			"bad clock":                  op("note", note, "yesterday", map[string]any{"title": "Later"}),
			"bad time":                   op("subnotebook", p1, later, map[string]any{"archived_at": "tuesday"}),
			"a version from outside":     op("file_version", uuid.NewString(), later, map[string]any{"file_id": uuid.NewString()}),
		}
		for name, o := range cases {
			t.Run(name, func(t *testing.T) {
				res := w.push("owner", o)[0]
				wantStatus(t, res, "rejected")
				if res.Message == "" {
					t.Error("a rejection must say why")
				}
			})
		}
		wantRefused(t, "another's name on a note", w.push("member", op("note", note, later, map[string]any{"created_by": w.users["member"]}))[0], "cannot be changed")
		// A rejected edit comes back with the server's row to revert to.
		res := w.push("owner", op("note", note, later, map[string]any{"title": "\n"}))[0]
		if res.Row == nil || res.Row.Fields["title"] != "Ok" || res.Row.Fields["subnotebook_id"] != p1 {
			t.Fatalf("rejection row = %+v", res.Row)
		}
		// What is right is taken: no language, no title.
		w.all("owner", op("subnotebook", p1, later, map[string]any{"language": ""}), op("note", note, later, map[string]any{"title": ""}))
		// A subnotebook that goes to the trash keeps its notes, and they stay
		// editable.
		last := hlcAt(now.Add(2*time.Second), "a")
		w.all("owner", op("subnotebook", p1, last, map[string]any{"deleted_at": now}), op("note", note, last, map[string]any{"title": "First"}))
		if got := w.rowFields("note", note); got["subnotebook_id"] != p1 || got["title"] != "First" {
			t.Fatalf("note = %v", got)
		}
	})
}

func TestGuestsSeeAndChangeOnlySharedSubnotebooks(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		h := hlcAt(time.Now(), "a")
		shared, hidden := uuid.NewString(), uuid.NewString()
		w.all("owner",
			op("note_template", uuid.NewString(), h, map[string]any{"name": "Unannounced", "sort_key": "a0"}),
			op("subnotebook", shared, h, newSubnotebook("Shared")),
			op("subnotebook", hidden, h, newSubnotebook("Hidden")),
			op("note", uuid.NewString(), h, newNote(shared, nil, "Visible")),
			op("note", uuid.NewString(), h, newNote(hidden, nil, "Not visible")),
			op("note", uuid.NewString(), h, newNote(nil, nil, "The owner's own")),
		)
		_, err := d.ExecContext(ctx, rebind(d, "INSERT INTO subnotebook_people (subnotebook_id, user_id, role, created_at) VALUES (?, ?, 'editor', ?)"), shared, w.users["guest"], store.Now())
		must(t, err)

		snap, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		var titles []string
		for _, r := range snap.Rows {
			switch r.Entity {
			case "note":
				titles = append(titles, r.Fields["title"].(string))
			case "subnotebook":
				titles = append(titles, r.Fields["name"].(string))
			default:
				titles = append(titles, r.Entity)
			}
		}
		if !reflect.DeepEqual(titles, []string{"Shared", "Visible"}) {
			t.Fatalf("guest sees %v", titles)
		}
		changes, err := w.svc.Pull(ctx, w.users["guest"], w.ws, 0)
		must(t, err)
		if len(changes.Changes) != 2 || changes.Seq != 6 {
			t.Fatalf("guest pull = %d changes up to %d, want 2 up to 6", len(changes.Changes), changes.Seq)
		}

		later := hlcAt(time.Now().Add(time.Second), "g")
		wantStatus(t, w.push("guest", op("note", uuid.NewString(), later, newNote(shared, nil, "The guest's")))[0], "applied")
		// One for a subnotebook they don't see is kept, as their own.
		if got := w.takes("guest", op("note", uuid.NewString(), later, newNote(hidden, nil, "Sneaky"))); got["subnotebook_id"] != nil || got["unfiled_by"] != w.users["guest"] {
			t.Fatalf("a guest's note for a hidden subnotebook: %v", got)
		}
		// An editor changes the subnotebook itself, but not whether there is one.
		wantStatus(t, w.push("guest", op("subnotebook", shared, later, map[string]any{"name": "Ours"}))[0], "applied")
		wantStatus(t, w.push("guest", op("subnotebook", shared, later, map[string]any{"deleted_at": "2030-01-01T00:00:00Z"}))[0], "rejected")
		wantStatus(t, w.push("guest", op("subnotebook", uuid.NewString(), later, newSubnotebook("Mine")))[0], "rejected")
		// A refused write to a subnotebook they can't see says nothing of it.
		if res := w.push("guest", op("subnotebook", hidden, later, map[string]any{"name": "Mine"}))[0]; res.Status != "rejected" || res.Row != nil {
			t.Fatalf("a guest's write to a hidden subnotebook: %s, row %v", res.Status, res.Row)
		}
	})
}

func rebind(d *db.DB, q string) string {
	if d.Dialect != db.Postgres {
		return q
	}
	out, n := []byte{}, 0
	for i := 0; i < len(q); i++ {
		if q[i] == '?' {
			n++
			out = append(out, '$')
			out = append(out, strconv.Itoa(n)...)
			continue
		}
		out = append(out, q[i])
	}
	return string(out)
}

// The browser's clock rules are checked against the same cases.
func TestSharedHLCVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/sync-vectors.json")
	must(t, err)
	var v struct {
		Valid, Invalid, Ordered []string
	}
	must(t, json.Unmarshal(raw, &v))
	now := time.UnixMilli(1793237400000)
	for _, h := range v.Valid {
		if err := syncer.CheckHLC(h, now); err != nil {
			t.Errorf("%q should be valid: %v", h, err)
		}
	}
	for _, h := range v.Invalid {
		if syncer.CheckHLC(h, now) == nil {
			t.Errorf("%q should be invalid", h)
		}
	}
	if !sort.StringsAreSorted(v.Ordered) {
		t.Error("ordered vectors are not in string order")
	}
}

// A guest's edit that lost to a newer one, to a note they no longer see,
// is refused rather than taken as a change that did nothing: their device
// drops its copy of the edit instead of keeping a row it cannot see.
func TestGuestStaleEditAfterLosingAccess(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		p, note := w.subnotebook("Shared"), uuid.NewString()
		wantStatus(t, w.push("owner", op("note", note, hlcAt(now, "a"), newNote(p, nil, "Tomatoes")))[0], "applied")
		w.share(p, true)
		// The guest edits offline; the owner edits the same field later.
		stale := op("note", note, hlcAt(now.Add(time.Second), "guest"), map[string]any{"title": "Mine"})
		wantStatus(t, w.push("owner", op("note", note, hlcAt(now.Add(2*time.Second), "a"), map[string]any{"title": "Theirs"}))[0], "applied")
		w.share(p, false)
		res := w.push("guest", stale)[0]
		if res.Status != "rejected" || res.Row != nil {
			t.Fatalf("stale edit by a guest without access = %s, row %v; want rejected with no row", res.Status, res.Row)
		}
		// With access, the same kind of edit is simply outdated.
		w.share(p, true)
		late := op("note", note, hlcAt(now.Add(time.Second), "guest"), map[string]any{"title": "Mine again"})
		wantStatus(t, w.push("guest", late)[0], "applied")
	})
}

// A new device gets the trash with everything else, so a note restored
// later comes back whole, its document with it, rather than as a row
// holding only deleted_at.
func TestBootstrapHoldsTheTrash(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		now := time.Now()
		p, note := w.subnotebook("Garden"), uuid.NewString()
		w.push("owner",
			op("note", note, hlcAt(now, "a"), newNote(p, nil, "Tomatoes")),
			op("note_update", uuid.NewString(), hlcAt(now, "a"), noteRow(note, edit(t, 90, "Dig."))),
			op("note", note, hlcAt(now.Add(time.Second), "a"), map[string]any{"deleted_at": now.UTC().Format(time.RFC3339Nano)}),
		)
		snap, err := w.svc.Bootstrap(ctx, w.users["member"], w.ws)
		must(t, err)
		got := map[string]map[string]any{}
		for _, r := range snap.Rows {
			got[r.Entity] = r.Fields
		}
		if got["note"]["title"] != "Tomatoes" || got["note"]["deleted_at"] == nil || got["note_update"]["note_id"] != note {
			t.Fatalf("bootstrap = %v, want the deleted note and its document", got)
		}
	})
}

// checkTree holds the notebook's notes to a tree: each in a subnotebook or in
// someone's Unfiled, in the same place as its parent, none inside itself, and
// at most 64 under the first, whatever order the moves came in.
func checkTree(t *testing.T, w *world) {
	t.Helper()
	d := w.st.DB()
	rows, err := d.QueryContext(context.Background(), rebind(d, "SELECT id, COALESCE(parent_id, ''), COALESCE(subnotebook_id, ''), COALESCE(unfiled_by, '') FROM notes WHERE notebook_id = ?"), w.ws)
	must(t, err)
	defer func() { _ = rows.Close() }()
	type note struct{ parent, subnotebook, unfiled string }
	notes := map[string]note{}
	for rows.Next() {
		var id string
		var p note
		must(t, rows.Scan(&id, &p.parent, &p.subnotebook, &p.unfiled))
		notes[id] = p
	}
	must(t, rows.Err())
	for id, p := range notes {
		if (p.subnotebook == "") == (p.unfiled == "") {
			t.Fatalf("note %s is in the subnotebook %q and the Unfiled of %q", id, p.subnotebook, p.unfiled)
		}
		depth := 0
		for at := p.parent; at != ""; at = notes[at].parent {
			above, ok := notes[at]
			if !ok || above.subnotebook != p.subnotebook || above.unfiled != p.unfiled {
				t.Fatalf("note %s is under %s, which is missing or in another place", id, at)
			}
			if depth++; depth > 64 {
				t.Fatalf("note %s is inside itself, or more than 64 deep", id)
			}
		}
	}
}
