package syncer_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math/rand/v2"
	"os"
	"reflect"
	"slices"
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
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// world is a library with members, on a fresh database.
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
	must(t, st.CreateLibrary(ctx, sqlitedb.CreateLibraryParams{ID: w.ws, Name: "Team", Slug: "team-" + w.ws[:8], Now: now}))
	for _, role := range []string{"owner", "member", "guest"} {
		id := uuid.NewString()
		must(t, st.CreateUser(ctx, sqlitedb.CreateUserParams{ID: id, Email: role + "-" + id[:8] + "@example.com", Name: role, Now: now}))
		must(t, st.CreateMembership(ctx, sqlitedb.CreateMembershipParams{LibraryID: w.ws, UserID: id, Role: role, Now: now}))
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
	res, _, err := w.svc.Push(context.Background(), w.users[role], w.ws, ops)
	must(w.t, err)
	return res
}

func wantStatus(t *testing.T, res syncer.Result, status string) {
	t.Helper()
	if res.Status != status {
		t.Fatalf("op %s: status %s (%s), want %s", res.OpID, res.Status, res.Message, status)
	}
}

func newProject(name string) map[string]any {
	return map[string]any{"name": name, "subtitle": "", "author_name": "", "type": "novel", "status": "drafting", "language": "en-US",
		"description": "", "color": "blue", "series_id": nil, "series_number": "", "sort_key": "a0", "archived_at": nil, "deleted_at": nil}
}

func newSeries(name string) map[string]any {
	return map[string]any{"name": name, "description": "", "sort_key": "a0", "deleted_at": nil}
}

func newSection(project, title string) map[string]any {
	return map[string]any{"project_id": project, "parent_id": nil, "kind": "scene", "role": "", "title": title, "synopsis": "", "body": "",
		"numbered": true, "included": true, "sort_key": "a0", "deleted_at": nil}
}

// sectionIn is a new section inside another.
func sectionIn(project, parent, title string) map[string]any {
	return merge(newSection(project, title), map[string]any{"parent_id": parent})
}

func (w *world) newFolder(role string, project any, name string) map[string]any {
	return map[string]any{"project_id": project, "parent_id": nil, "name": name, "made_by": w.users[role], "deleted_at": nil}
}

// project makes a project as the owner, a little in the past, so edits a
// test makes now are newer.
func (w *world) project(name string) string {
	w.t.Helper()
	id := uuid.NewString()
	h := hlcAt(time.Now().Add(-time.Minute), "a")
	for _, res := range w.push("owner", op("project", id, h, newProject(name)), bibleOf(id, h)) {
		wantStatus(w.t, res, "applied")
	}
	return id
}

// pairID is the ID the row for a file on a page gets on every device: a
// hash of the two IDs, so adding the same one twice makes one row.
func pairID(a, b string) string { return ids.Pair(a, b) }

func TestPushPullBootstrap(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		now := time.Now()
		series, p, section := uuid.NewString(), uuid.NewString(), uuid.NewString()
		res := w.push("owner",
			op("series", series, hlcAt(now, "a"), newSeries("The Garden Books")),
			op("project", p, hlcAt(now, "a"), merge(newProject("Garden"), map[string]any{"series_id": series, "series_number": "2.5"})),
			op("section", section, hlcAt(now, "a"), newSection(p, "Tomatoes")),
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
		// No such library, or not a member of it, look the same.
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
		p, section := w.project("Garden"), uuid.NewString()
		wantStatus(t, w.push("owner", op("section", section, hlcAt(now, "a"), newSection(p, "Draft")))[0], "applied")

		// Two devices edit different fields: both win.
		later := now.Add(time.Second)
		w.push("owner", op("section", section, hlcAt(later, "a"), map[string]any{"title": "From A"}))
		w.push("member", op("section", section, hlcAt(later, "b"), map[string]any{"body": "From B"}))
		// An older edit to the title arrives late and loses, quietly.
		res := w.push("member", op("section", section, hlcAt(now.Add(500*time.Millisecond), "b"), map[string]any{"title": "Stale"}))
		wantStatus(t, res[0], "applied")

		snap, err := w.svc.Bootstrap(ctx, w.users["owner"], w.ws)
		must(t, err)
		got := w.rowFields("section", section)
		if got["title"] != "From A" || got["body"] != "From B" {
			t.Fatalf("merged row = %v", got)
		}
		// The losing write logged nothing. (The write to the body also
		// logged a row of the section's document: five changes, and the project's bible.)
		if snap.Seq != 6 {
			t.Fatalf("seq = %d, want 6", snap.Seq)
		}
	})
}

// Pushes to one row at once merge in turn: none loses another's
// value or the clock it was written under (on Postgres, where pushes run side by side).
func TestPushesToOneRowAtOnceAllLand(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		section := w.chain(w.project("Garden"), 1)[0]
		for round := range 6 {
			want := map[string]any{"title": fmt.Sprintf("Title %d", round), "synopsis": fmt.Sprintf("Synopsis %d", round),
				"kind": []string{"chapter", "part"}[round%2], "role": []string{"prologue", "epilogue"}[round%2], "sort_key": fmt.Sprintf("a%d", round+1)}
			h := hlcAt(time.Now().Add(time.Duration(round+1)*10*time.Millisecond), "a")
			var wg sync.WaitGroup
			errs := make(chan error, len(want))
			for name, value := range want {
				wg.Go(func() {
					res, _, err := w.svc.Push(ctx, w.users["member"], w.ws, []syncer.Op{op("section", section, h, map[string]any{name: value})})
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
			got, err := w.svc.Get(ctx, w.users["owner"], w.ws, "section", section)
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
		o := op("project", uuid.NewString(), hlcAt(time.Now(), "a"), newProject("Once"))
		wantStatus(t, w.push("owner", o)[0], "applied")
		wantStatus(t, w.push("owner", o)[0], "duplicate")
	})
}

func TestRejections(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		h := hlcAt(now, "a")
		p1, p2, other, series, gone := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
		section := uuid.NewString()
		for _, res := range w.push("owner",
			op("project", p1, h, newProject("One")),
			op("project", p2, h, newProject("Two")),
			op("series", series, h, newSeries("Saga")),
			op("series", gone, h, merge(newSeries("Dropped"), map[string]any{"deleted_at": now})),
			op("section", other, h, newSection(p2, "Elsewhere")),
			op("section", section, h, newSection(p1, "Ok")),
		) {
			wantStatus(t, res, "applied")
		}
		later := hlcAt(now.Add(time.Second), "a")

		cases := map[string]syncer.Op{
			"unknown entity":         op("spaceship", uuid.NewString(), h, map[string]any{}),
			"unknown field":          op("section", section, later, map[string]any{"color": "red"}),
			"empty name":             op("project", p1, later, map[string]any{"name": ""}),
			"padded title":           op("section", section, later, map[string]any{"title": " x "}),
			"title too long":         op("section", section, later, map[string]any{"title": strings.Repeat("x", 301)}),
			"bad enum":               op("project", p1, later, map[string]any{"color": "mauve"}),
			"bad type":               op("project", p1, later, map[string]any{"type": "saga"}),
			"empty type":             op("project", p1, later, map[string]any{"type": ""}),
			"bad status":             op("project", p1, later, map[string]any{"status": "todo"}),
			"bad language":           op("project", p1, later, map[string]any{"language": "English (US)"}),
			"bad kind":               op("section", section, later, map[string]any{"kind": "act"}),
			"bad role":               op("section", section, later, map[string]any{"role": "colophon"}),
			"not a flag":             op("section", section, later, map[string]any{"numbered": "yes"}),
			"missing required":       op("section", uuid.NewString(), later, map[string]any{"project_id": p1, "kind": "scene", "title": "No sort key"}),
			"project with no type":   op("project", uuid.NewString(), later, map[string]any{"name": "Untyped", "sort_key": "a0"}),
			"dangling ref":           op("section", section, later, map[string]any{"parent_id": uuid.NewString()}),
			"parent elsewhere":       op("section", section, later, map[string]any{"parent_id": other}),
			"no such series":         op("project", p1, later, map[string]any{"series_id": uuid.NewString()}),
			"a series in the trash":  op("project", p1, later, map[string]any{"series_id": gone}),
			"a project as a series":  op("project", p1, later, map[string]any{"series_id": p2}),
			"immutable change":       op("section", section, later, map[string]any{"project_id": p2}),
			"section with no home":   op("section", uuid.NewString(), later, merge(newSection(p1, "Lost"), map[string]any{"project_id": nil})),
			"clock from future":      op("section", section, hlcAt(now.Add(time.Hour), "a"), map[string]any{"title": "Later"}),
			"bad clock":              op("section", section, "yesterday", map[string]any{"title": "Later"}),
			"bad time":               op("project", p1, later, map[string]any{"archived_at": "tuesday"}),
			"a version from outside": op("file_version", uuid.NewString(), later, map[string]any{"file_id": uuid.NewString()}),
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
		// A rejected edit comes back with the server's row to revert to.
		res := w.push("owner", op("section", section, later, map[string]any{"title": "\n"}))[0]
		if res.Row == nil || res.Row.Fields["title"] != "Ok" {
			t.Fatalf("rejection row = %+v", res.Row)
		}
		// What is right is taken: a live series, every role and language.
		wantStatus(t, w.push("owner", op("project", p1, later, map[string]any{"series_id": series, "series_number": "2.5", "language": ""}))[0], "applied")
		wantStatus(t, w.push("owner", op("section", section, later, map[string]any{"title": "", "kind": "matter", "role": "about-author"}))[0], "applied")
		// A series that goes to the trash later stays on its projects, and
		// they stay editable.
		last := hlcAt(now.Add(2*time.Second), "a")
		wantStatus(t, w.push("owner", op("series", series, last, map[string]any{"deleted_at": now}))[0], "applied")
		wantStatus(t, w.push("owner", op("project", p1, last, map[string]any{"name": "First"}))[0], "applied")
		if got := w.rowFields("project", p1); got["series_id"] != series || got["name"] != "First" {
			t.Fatalf("project = %v", got)
		}
	})
}

func TestGuestsSeeAndChangeOnlySharedProjects(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		h := hlcAt(time.Now(), "a")
		series, shared, private := uuid.NewString(), uuid.NewString(), uuid.NewString()
		w.push("owner",
			op("series", series, h, newSeries("Unannounced")),
			op("project", shared, h, merge(newProject("Shared"), map[string]any{"series_id": series})),
			op("project", private, h, newProject("Private")),
			op("section", uuid.NewString(), h, newSection(shared, "Visible")),
			op("section", uuid.NewString(), h, newSection(private, "Hidden")),
			op("page", topPage(w.ws), h, pageIn(w.membersBible(), nil, "Library")),
		)
		_, err := d.ExecContext(ctx, rebind(d, "INSERT INTO project_people (project_id, user_id, role, created_at) VALUES (?, ?, 'co_author', ?)"), shared, w.users["guest"], store.Now())
		must(t, err)

		snap, err := w.svc.Bootstrap(ctx, w.users["guest"], w.ws)
		must(t, err)
		var titles []string
		for _, r := range snap.Rows {
			switch r.Entity {
			case "section":
				titles = append(titles, r.Fields["title"].(string))
			case "project":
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
		if len(changes.Changes) != 2 || changes.Seq != 8 {
			t.Fatalf("guest pull = %d changes up to %d, want 2 up to 8", len(changes.Changes), changes.Seq)
		}

		later := hlcAt(time.Now().Add(time.Second), "g")
		wantStatus(t, w.push("guest", op("section", uuid.NewString(), later, newSection(shared, "Guest scene")))[0], "applied")
		wantStatus(t, w.push("guest", op("section", uuid.NewString(), later, newSection(private, "Sneaky")))[0], "rejected")
		// A co-author changes the project itself, but not whether there is one.
		wantStatus(t, w.push("guest", op("project", shared, later, map[string]any{"name": "Ours"}))[0], "applied")
		wantStatus(t, w.push("guest", op("project", shared, later, map[string]any{"deleted_at": "2030-01-01T00:00:00Z"}))[0], "rejected")
		wantStatus(t, w.push("guest", op("project", uuid.NewString(), later, newProject("Mine")))[0], "rejected")
		wantStatus(t, w.push("guest", op("series", uuid.NewString(), later, newSeries("Mine")))[0], "rejected")
		// A refused write to a series they can't see says nothing of it.
		if res := w.push("guest", op("series", series, later, map[string]any{"name": "Mine"}))[0]; res.Status != "rejected" || res.Row != nil {
			t.Fatalf("a guest's write to a series: %s, row %v", res.Status, res.Row)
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

// replica is a simulated device: a local copy, an outbox and a clock,
// following the same rules as web/src/lib/sync.
type replica struct {
	stats   *stats
	role    string
	clock   clock
	rows    map[string]*localRow // entity/id
	outbox  []syncer.Op
	lastSeq int64
}

type localRow struct {
	entity string
	values map[string]any
	clocks map[string]string
}

func key(entity, id string) string { return entity + "/" + id }

func (r *replica) edit(now int64, entity, id string, fields map[string]any) {
	h := r.clock.tick(now)
	row := r.rows[key(entity, id)]
	if row == nil {
		row = &localRow{entity: entity, values: map[string]any{}, clocks: map[string]string{}}
		r.rows[key(entity, id)] = row
	}
	for k, v := range fields {
		row.values[k] = v
		row.clocks[k] = h
	}
	r.outbox = append(r.outbox, op(entity, id, h, fields))
}

// applyRemote takes each field only if it is newer than the local one.
func (r *replica) applyRemote(entity, id string, fields map[string]any, clocks map[string]string) {
	row := r.rows[key(entity, id)]
	if row == nil {
		row = &localRow{entity: entity, values: map[string]any{}, clocks: map[string]string{}}
		r.rows[key(entity, id)] = row
	}
	for k, v := range fields {
		// A field nothing has written yet (one only the server sets) has no
		// clock, and the app takes nothing from it, as here.
		if clocks[k] == "" {
			continue
		}
		r.clock.observe(clocks[k])
		if clocks[k] > row.clocks[k] {
			row.values[k] = v
			row.clocks[k] = clocks[k]
		}
	}
}

// stats counts what a run exercised, so a run that tests nothing fails.
type stats struct {
	rejected, duplicate, applied int
	// newest is the highest HLC of any accepted write to each field,
	// keyed entity/id/field: the value last-writer-wins must keep.
	newest map[string]string
	// creators of each row made under a derived ID, by device.
	creators map[string]map[string]bool
	// shares counts projects given to or taken from the guest; resets,
	// the times a device found its copy out of date and started again.
	shares, resets int
	// rest and restRefused count writes through REST; lastSection is the
	// newest section op the server took from a device; treeRefused counts
	// the moves refused for the tree they would make.
	rest, restRefused, treeRefused int
	lastSection                    *syncer.Op
}

// push sends the whole outbox. A rejected op's fields fall back to the
// server's copy wherever the rejected op was the last local write.
func (r *replica) push(w *world, dup bool) {
	if len(r.outbox) == 0 {
		return
	}
	ops := r.outbox
	if dup {
		ops = append(append([]syncer.Op{}, ops...), ops[0])
	}
	res := w.push(r.role, ops...)
	for _, x := range res {
		switch x.Status {
		case "rejected":
			r.stats.rejected++
			if strings.Contains(x.Message, "inside itself") || strings.Contains(x.Message, "deep at most") {
				r.stats.treeRefused++
			}
		case "duplicate":
			r.stats.duplicate++
		default:
			r.stats.applied++
		}
	}
	for i, o := range ops {
		if res[i].Status == "rejected" {
			continue
		}
		if o.Entity == "section" {
			r.stats.lastSection = &ops[i]
		}
		for name := range o.Fields {
			k := key(o.Entity, o.ID) + "/" + name
			if o.HLC > r.stats.newest[k] {
				r.stats.newest[k] = o.HLC
			}
		}
	}
	for i, o := range r.outbox {
		if res[i].Status != "rejected" {
			continue
		}
		row := r.rows[key(o.Entity, o.ID)]
		for name := range o.Fields {
			if row.clocks[name] != o.HLC {
				continue
			}
			if res[i].Row == nil {
				delete(row.values, name)
				delete(row.clocks, name)
				continue
			}
			row.values[name] = res[i].Row.Fields[name]
			row.clocks[name] = res[i].Row.Clocks[name]
		}
		if len(row.values) == 0 {
			delete(r.rows, key(o.Entity, o.ID))
		}
	}
	r.outbox = nil
}

func (r *replica) pull(w *world) {
	for {
		changes, err := w.svc.Pull(context.Background(), w.users[r.role], w.ws, r.lastSeq)
		if apperr.KindOf(err) == apperr.Gone {
			r.stats.resets++
			r.bootstrap(w)
			return
		}
		must(w.t, err)
		for _, c := range changes.Changes {
			r.applyRemote(c.Entity, c.ID, c.Fields, c.Clocks)
		}
		r.lastSeq = changes.Seq
		if !changes.More {
			return
		}
	}
}

// bootstrap replaces the copy with the server's, then replays the unsent
// outbox on top, as the browser does when a pull answers 410.
func (r *replica) bootstrap(w *world) {
	snap, err := w.svc.Bootstrap(context.Background(), w.users[r.role], w.ws)
	must(w.t, err)
	r.rows = map[string]*localRow{}
	for _, row := range snap.Rows {
		r.applyRemote(row.Entity, row.ID, row.Fields, row.Clocks)
	}
	for _, o := range r.outbox {
		fields, clocks := map[string]any{}, map[string]string{}
		for k, raw := range o.Fields {
			var v any
			must(w.t, json.Unmarshal(raw, &v))
			fields[k], clocks[k] = v, o.HLC
		}
		r.applyRemote(o.Entity, o.ID, fields, clocks)
	}
	r.lastSeq = snap.Seq
}

// share gives the guest a project or takes it away, as accounts does:
// the access row and a reset of the guest's copy in one transaction.
func (w *world) share(project string, on bool) {
	ctx := context.Background()
	must(w.t, w.st.InTx(ctx, func(q store.Queries) error {
		var err error
		if on {
			err = q.PutProjectPerson(ctx, sqlitedb.PutProjectPersonParams{ProjectID: project, UserID: w.users["guest"], Role: "co_author", Now: store.Now()})
		} else {
			_, err = q.DeleteProjectPerson(ctx, sqlitedb.DeleteProjectPersonParams{ProjectID: project, UserID: w.users["guest"]})
		}
		if err != nil {
			return err
		}
		return store.ResetMember(ctx, q, w.ws, w.users["guest"])
	}))
}

// live is the replica's rows that are not deleted, as the server would
// show them: rows hanging off a deleted page are hidden with it.
func (r *replica) live() map[string]localRow {
	out := map[string]localRow{}
	for k, row := range r.rows {
		if row.values["deleted_at"] != nil {
			continue
		}
		if page, ok := row.values["page_id"].(string); ok {
			if p := r.rows[key("page", page)]; p == nil || p.values["deleted_at"] != nil {
				continue
			}
		}
		out[k] = *row
	}
	return out
}

func TestConvergence(t *testing.T) {
	rounds := 1200
	if s := os.Getenv("PRESTON_FUZZ_ROUNDS"); s != "" {
		rounds, _ = strconv.Atoi(s)
	}
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		for _, seed := range []uint64{1, 2, 3} {
			t.Run(fmt.Sprintf("seed %d", seed), func(t *testing.T) {
				converge(t, d, seed, rounds)
			})
		}
	})
}

func converge(t *testing.T, d *db.DB, seed uint64, rounds int) {
	ctx := context.Background()
	w := newWorld(t, d)
	rng := rand.New(rand.NewPCG(seed, 99))
	script := rand.New(rand.NewPCG(seed, 7))
	base := time.Now().Add(-30 * time.Second).UnixMilli()
	st := &stats{newest: map[string]string{}, creators: map[string]map[string]bool{}}
	devices := []*replica{
		{stats: st, role: "owner", clock: clock{node: "owner"}, rows: map[string]*localRow{}},
		{stats: st, role: "owner", clock: clock{node: "laptop"}, rows: map[string]*localRow{}},
		{stats: st, role: "member", clock: clock{node: "member"}, rows: map[string]*localRow{}},
		// The guest is given projects and loses them partway through.
		{stats: st, role: "guest", clock: clock{node: "guest"}, rows: map[string]*localRow{}},
	}
	shared := map[string]bool{}
	offline := make([]bool, len(devices))
	stamp := func(ms int64) string { return time.UnixMilli(ms).UTC().Format(time.RFC3339Nano) }
	madeBy := func(id string, dev *replica) {
		if st.creators[id] == nil {
			st.creators[id] = map[string]bool{}
		}
		st.creators[id][dev.clock.node] = true
	}

	// A series and two projects, made on the first device and synced, and
	// a page in each project for files to be put on.
	first := devices[0]
	series := uuid.NewString()
	first.edit(base, "series", series, newSeries("Saga"))
	var projects, pages, files []string
	for i := range 2 {
		p, page := uuid.NewString(), uuid.NewString()
		first.edit(base, "project", p, merge(newProject(fmt.Sprintf("Project %d", i)), map[string]any{"series_id": series}))
		first.edit(base, "space", syncer.SpaceID(p, "bible"), newSpace("bible", p, nil))
		first.edit(base, "page", page, newPage(p, nil, fmt.Sprintf("Page %d", i)))
		projects, pages = append(projects, p), append(pages, page)
	}
	template := uuid.NewString()
	first.edit(base, "page_template", template, map[string]any{"name": "Ship", "color": "blue", "recognized": false, "fields": []any{}, "body": "", "sort_key": "a0", "deleted_at": nil})
	first.push(w, false)
	book := &bibles{w: w, rng: rand.New(rand.NewPCG(seed, 23)), projects: projects, series: series, template: template, did: map[string]int{}, madeBy: madeBy}
	for i := range 2 {
		up, err := w.svc.CreateFile(ctx, w.users["owner"], w.ws, syncer.NewFile{Name: fmt.Sprintf("map-%d.png", i), Mime: "image/png", StorageKey: uuid.NewString(), Size: 1}, syncer.Limits{})
		must(t, err)
		files = append(files, up.File.ID)
	}
	for _, dev := range devices {
		dev.pull(w)
	}

	type child struct{ entity, id string }
	var children []child
	var sections, folders []string
	home := map[string]string{} // section -> its project
	ms := base
	// inProject is a section of a project, or nil when there is none.
	inProject := func(rng *rand.Rand, project string) any {
		var in []string
		for _, id := range sections {
			if home[id] == project {
				in = append(in, id)
			}
		}
		if len(in) == 0 {
			return nil
		}
		return in[rng.IntN(len(in))]
	}
	for range rounds {
		ms += int64(rng.IntN(5)) // devices often act in the same millisecond
		i := rng.IntN(len(devices))
		dev := devices[i]
		// A script writes through REST now and then, with a generator of
		// its own so the devices' runs play out the same without it.
		if len(sections) > 0 && script.IntN(4) == 0 {
			id := sections[script.IntN(len(sections))]
			// Often the section a device just wrote, so the two contend.
			var after map[string]json.RawMessage
			if st.lastSection != nil && script.IntN(2) == 0 {
				id, after = st.lastSection.ID, st.lastSection.Fields
			}
			switch script.IntN(10) {
			case 0:
				made, p := uuid.NewString(), projects[script.IntN(len(projects))]
				if restWrite(t, w, st, script, ms, syncer.Write{Entity: "section", ID: made, Mode: syncer.Create,
					Fields: restFields(map[string]any{"title": "From a script", "project_id": p, "kind": "chapter"})}) {
					sections = append(sections, made)
					home[made] = p
				}
			case 1:
				restWrite(t, w, st, script, ms, syncer.Write{Entity: "section", ID: id, Mode: syncer.Delete})
			case 2, 3:
				// A file on a page, added (or brought back) or taken off.
				page, file := pages[script.IntN(len(pages))], files[script.IntN(len(files))]
				if script.IntN(2) == 0 {
					restWrite(t, w, st, script, ms, syncer.Write{Entity: "page_file", Mode: syncer.Upsert,
						Fields: restFields(map[string]any{"page_id": page, "file_id": file})})
				} else {
					restWrite(t, w, st, script, ms, syncer.Write{Entity: "page_file", ID: pairID(page, file), Mode: syncer.Delete})
				}
			default:
				parent, _ := inProject(script, home[id]).(string)
				restWrite(t, w, st, script, ms, scriptUpdate(script, id, parent, after))
			}
		}
		// And so does each device in its bibles and notes.
		if book.rng.IntN(2) == 0 {
			book.act(dev, ms)
		}
		switch roll := rng.IntN(100); {
		case roll < 8:
			offline[i] = !offline[i]
		case roll < 20 && !offline[i]:
			dev.push(w, rng.IntN(4) == 0)
		case roll < 32 && !offline[i]:
			dev.pull(w)
		case roll >= 91 && roll < 94:
			p := projects[rng.IntN(len(projects))]
			shared[p] = !shared[p]
			w.share(p, shared[p])
			st.shares++
		// Every device works out the same ID for a file on a page, so devices
		// apart race to make one row.
		case roll >= 94:
			page, file := pages[rng.IntN(len(pages))], files[rng.IntN(len(files))]
			if dev.rows[key("page", page)] == nil {
				continue
			}
			var del any
			if rng.IntN(3) == 0 {
				del = stamp(ms)
			}
			id := pairID(page, file)
			if dev.rows[key("page_file", id)] != nil {
				dev.edit(ms, "page_file", id, map[string]any{"deleted_at": del})
				continue
			}
			// A second maker names themselves as adding it, and is refused:
			// their device takes the row as the first made it.
			dev.edit(ms, "page_file", id, map[string]any{"page_id": page, "file_id": file, "added_by": w.users[dev.role], "deleted_at": del})
			madeBy(id, dev)
		// A small pool of sections, so devices keep colliding on the same fields.
		case len(sections) == 0 || (roll < 45 && len(sections) < 15):
			id, p := uuid.NewString(), projects[rng.IntN(len(projects))]
			fields := newSection(p, fmt.Sprintf("Section %d", len(sections)))
			if rng.IntN(2) == 0 {
				fields["parent_id"] = inProject(rng, p)
			}
			dev.edit(ms, "section", id, fields)
			sections = append(sections, id)
			home[id] = p
		case roll < 52:
			// Folders move between projects and Library Files, which no
			// guest sees: the only rows whose project changes.
			var project any
			if n := rng.IntN(3); n < 2 {
				project = projects[n]
			}
			if len(folders) < 4 {
				id := uuid.NewString()
				dev.edit(ms, "folder", id, w.newFolder(dev.role, project, "Research"))
				folders = append(folders, id)
				continue
			}
			id := folders[rng.IntN(len(folders))]
			if dev.rows[key("folder", id)] == nil {
				continue
			}
			dev.edit(ms, "folder", id, map[string]any{"project_id": project, "name": fmt.Sprintf("Research %d", rng.IntN(100))})
		case roll < 62:
			// Something hanging off a page.
			page := pages[rng.IntN(len(pages))]
			if dev.rows[key("page", page)] == nil {
				continue
			}
			switch rng.IntN(4) {
			case 0:
				thread, comment := uuid.NewString(), uuid.NewString()
				me := w.users[dev.role]
				dev.edit(ms, "page_thread", thread, map[string]any{"page_id": page, "created_by": me, "quote": "x", "anchor": "", "resolved_at": nil, "deleted_at": nil})
				dev.edit(ms, "page_comment", comment, map[string]any{"page_id": page, "thread_id": thread, "author_id": me, "body": "Looks good", "edited_at": nil, "deleted_at": nil})
				children = append(children, child{"page_thread", thread}, child{"page_comment", comment})
			case 1:
				// A locked page refuses the rest's edits until it is unlocked.
				var by any
				if dev.rows[key("page", page)].values["locked_by"] == nil {
					by = w.users[dev.role]
				}
				dev.edit(ms, "page", page, map[string]any{"locked_by": by})
			default:
				if len(children) == 0 {
					continue
				}
				c := children[rng.IntN(len(children))]
				if dev.rows[key(c.entity, c.id)] == nil {
					continue
				}
				if c.entity == "page_thread" {
					dev.edit(ms, c.entity, c.id, map[string]any{"resolved_at": []any{nil, stamp(ms)}[rng.IntN(2)]})
				} else {
					// Another member editing someone's comment is refused.
					dev.edit(ms, c.entity, c.id, map[string]any{"body": fmt.Sprintf("Edited %d", rng.IntN(100)), "edited_at": stamp(ms)})
				}
			}
		default:
			id := sections[rng.IntN(len(sections))]
			if dev.rows[key("section", id)] == nil {
				continue // this device has not seen the section yet
			}
			switch rng.IntN(10) {
			case 0:
				dev.edit(ms, "section", id, map[string]any{"title": fmt.Sprintf("Renamed %d", rng.IntN(1000))})
			case 1:
				dev.edit(ms, "section", id, map[string]any{"synopsis": fmt.Sprintf("Synopsis %d", rng.IntN(1000))})
			case 2, 3, 4:
				// Moves made apart can put two sections inside each other, or
				// a tree past its depth: the server refuses the second.
				dev.edit(ms, "section", id, book.withWords(map[string]any{"parent_id": inProject(rng, home[id])}))
			case 5:
				var at any
				if rng.IntN(3) == 0 {
					at = stamp(ms)
				}
				dev.edit(ms, "section", id, map[string]any{"deleted_at": at})
			case 6:
				dev.edit(ms, "section", id, map[string]any{"kind": "act"}) // invalid: rejected and reverted
			case 7:
				dev.edit(ms, "section", id, map[string]any{"role": []string{"", "prologue", "epilogue", "other"}[rng.IntN(4)], "included": rng.IntN(2) == 0})
			case 8:
				dev.edit(ms, "section", id, map[string]any{"body": fmt.Sprintf("Words %d", rng.IntN(1000))})
			default:
				dev.edit(ms, "section", id, map[string]any{"title": fmt.Sprintf("Edit %d", rng.IntN(1000)), "synopsis": fmt.Sprintf("Both %d", rng.IntN(1000))})
			}
		}
	}

	// Everyone comes online and syncs; a second round catches changes
	// pushed after an earlier device pulled.
	for range 2 {
		for _, dev := range devices {
			dev.push(w, false)
			dev.pull(w)
		}
	}

	// What the server shows each person: the live rows of what a new
	// device of theirs would get, which holds the trash too.
	view := func(role string) map[string]localRow {
		snap, err := w.svc.Bootstrap(ctx, w.users[role], w.ws)
		must(t, err)
		fresh := &replica{rows: map[string]*localRow{}}
		for _, r := range snap.Rows {
			fresh.rows[key(r.Entity, r.ID)] = &localRow{entity: r.Entity, values: r.Fields, clocks: r.Clocks}
		}
		return fresh.live()
	}
	server := view("owner")
	// Last writer wins: every field holds the newest accepted write.
	contested := 0
	for k, want := range st.newest {
		ent, rest, _ := cut(k)
		id, name, _ := cut(rest)
		row, ok := server[key(ent, id)]
		if !ok {
			continue // deleted
		}
		if got := row.clocks[name]; got != want && (got < want || !movedByServer(ent, name)) {
			t.Fatalf("%s keeps the write from %s, but the newest accepted write was %s", k, got, want)
		}
		contested++
	}
	raced := 0
	for _, by := range st.creators {
		if len(by) > 1 {
			raced++
		}
	}
	checkTree(t, w)
	book.check()
	if st.rejected == 0 || st.duplicate == 0 || st.applied < rounds/5 || len(server) < 10 || contested < 40 || raced == 0 ||
		st.shares < 2 || st.resets < 2 || st.rest < rounds/30 || st.treeRefused == 0 {
		t.Fatalf("the run exercised too little: %d applied, %d rejected, %d duplicates, %d contested fields, %d live rows, %d rows made on two devices, %d shares, %d resets, %d REST writes, %d moves refused",
			st.applied, st.rejected, st.duplicate, contested, len(server), raced, st.shares, st.resets, st.rest, st.treeRefused)
	}
	for n, dev := range devices {
		server := view(dev.role)
		book.private(dev.role, dev.rows)
		got := dev.live()
		if len(got) != len(server) {
			var extra, missing []string
			for k := range got {
				if _, ok := server[k]; !ok {
					extra = append(extra, k)
				}
			}
			for k := range server {
				if _, ok := got[k]; !ok {
					missing = append(missing, k)
				}
			}
			sort.Strings(extra)
			sort.Strings(missing)
			t.Fatalf("device %d has %d live rows, server has %d; only on the device: %v; only on the server: %v",
				n, len(got), len(server), extra, missing)
		}
		keys := make([]string, 0, len(server))
		for k := range server {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			want, have := server[k], got[k]
			if dev.role == "guest" {
				// What a guest is not told of, their device does not hold.
				entity, _, _ := cut(k)
				want.values, want.clocks = maps.Clone(want.values), maps.Clone(want.clocks)
				have.values = maps.Clone(have.values)
				for _, name := range map[string][]string{"project": {"series_id", "series_number"}, "space": {"moved_to_id"}}[entity] {
					if v := have.values[name]; v != nil && v != "" || have.clocks[name] != "" {
						t.Fatalf("a guest's device holds the %s of %s: %v", name, k, v)
					}
					delete(want.values, name)
					delete(want.clocks, name)
					delete(have.values, name)
				}
			}
			// A field nothing has written (one only the server sets, not yet
			// set) is empty on the server and absent on a device.
			for name, v := range want.values {
				if _, clocked := want.clocks[name]; !clocked && v == nil {
					if _, held := have.values[name]; !held {
						want.values = maps.Clone(want.values)
						delete(want.values, name)
					}
				}
			}
			if !reflect.DeepEqual(plain(have.values), plain(want.values)) || !reflect.DeepEqual(have.clocks, want.clocks) {
				t.Fatalf("device %d differs from the server on %s:\n device %v %v\n server %v %v", n, k, have.values, have.clocks, want.values, want.clocks)
			}
		}
	}
}

// plain is values as a device holds them, having come as JSON: a number
// from the log and one from a bootstrap are the same.
func plain(values map[string]any) map[string]any {
	raw, _ := json.Marshal(values)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return out
}

// restWrite is a script writing through REST beside the devices, stamped
// by the server's clock: here the simulated one, a little behind the
// devices', as a device's clock may be ahead of the server's. It makes
// sections, changes them, deletes them, and adds files to pages and takes
// them off.
// Its writes count toward last-writer-wins like any device's, and it gets
// back every value it sent. It reports whether the server took the write.
func restWrite(t *testing.T, w *world, st *stats, rng *rand.Rand, ms int64, wr syncer.Write) bool {
	t.Helper()
	role := []string{"owner", "member"}[rng.IntN(2)]
	behind := int64(rng.IntN(20))
	w.svc.SetNow(func() time.Time { return time.UnixMilli(ms - behind).UTC() })
	rec, _, err := w.svc.Write(context.Background(), w.users[role], w.ws, wr)
	w.svc.SetNow(store.Now)
	if apperr.KindOf(err) != 0 {
		st.restRefused++ // a section not pushed yet, or one inside what it was moved to
		return false
	}
	must(t, err)
	st.rest++
	for name, sent := range wr.Fields {
		got, _ := json.Marshal(rec.Fields[name])
		if string(got) != string(sent) {
			t.Fatalf("a REST %s of %s %s sent %s %s and got back %s", wr.Mode, wr.Entity, rec.ID, name, sent, got)
		}
	}
	written := slices.Collect(maps.Keys(wr.Fields))
	switch wr.Mode {
	case syncer.Create:
		written = slices.Collect(maps.Keys(rec.Fields))
	case syncer.Delete, syncer.Upsert:
		written = append(written, "deleted_at")
	}
	if wr.Mode == syncer.Delete && rec.Fields["deleted_at"] == nil || wr.Mode == syncer.Upsert && rec.Fields["deleted_at"] != nil {
		t.Fatalf("a REST %s of %s %s left deleted_at %v", wr.Mode, wr.Entity, rec.ID, rec.Fields["deleted_at"])
	}
	for _, name := range written {
		k := key(wr.Entity, rec.ID) + "/" + name
		c := rec.Clocks[name]
		if c == "" {
			continue // a field only the server sets, which it hasn't yet
		}
		// Every field it wrote is stamped now or later, even one it left as
		// it was: an older edit arriving afterward must not undo it. The
		// pair's own fields are fixed and left alone.
		if stamped, _ := strconv.ParseInt(c[:13], 10, 64); stamped < ms-behind && (wr.Mode != syncer.Upsert || name == "deleted_at") {
			t.Fatalf("a REST %s of %s %s left %s at %s, older than the server's clock", wr.Mode, wr.Entity, rec.ID, name, c)
		}
		if c > st.newest[k] {
			st.newest[k] = c
		}
	}
	return true
}

// scriptUpdate is a change to a section: often to a field the device's op
// it follows wrote, so the two contend.
func scriptUpdate(rng *rand.Rand, id, parent string, after map[string]json.RawMessage) syncer.Write {
	var values map[string]any
	pick := rng.IntN(5)
	for i, name := range []string{"title", "synopsis", "parent_id", "role", "included"} {
		if _, ok := after[name]; ok {
			pick = i
			break
		}
	}
	switch pick {
	case 0:
		values = map[string]any{"title": fmt.Sprintf("Scripted %d", rng.IntN(1000))}
	case 1:
		values = map[string]any{"synopsis": fmt.Sprintf("Script %d", rng.IntN(1000)), "kind": []string{"part", "chapter", "scene"}[rng.IntN(3)]}
	case 2:
		values = map[string]any{"parent_id": parent}
	case 3:
		values = map[string]any{"role": []string{"", "prologue", "epilogue"}[rng.IntN(3)]}
	default:
		values = map[string]any{"included": rng.IntN(2) == 0}
	}
	return syncer.Write{Entity: "section", ID: id, Mode: syncer.Update, Fields: restFields(values)}
}

func restFields(values map[string]any) map[string]json.RawMessage {
	raw := map[string]json.RawMessage{}
	for k, v := range values {
		raw[k], _ = json.Marshal(v)
	}
	return raw
}

func cut(s string) (string, string, bool) {
	for i := 0; i < len(s); i++ {
		if s[i] == '/' {
			return s[:i], s[i+1:], true
		}
	}
	return s, "", false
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

func merge(a, b map[string]any) map[string]any {
	for k, v := range b {
		a[k] = v
	}
	return a
}

// A guest's edit that lost to a newer one, to a section they no longer see,
// is refused rather than taken as a change that did nothing: their device
// drops its copy of the edit instead of keeping a row it cannot see.
func TestGuestStaleEditAfterLosingAccess(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		w := newWorld(t, d)
		now := time.Now()
		p, section := w.project("Shared"), uuid.NewString()
		wantStatus(t, w.push("owner", op("section", section, hlcAt(now, "a"), newSection(p, "Tomatoes")))[0], "applied")
		w.share(p, true)
		// The guest edits offline; the owner edits the same field later.
		stale := op("section", section, hlcAt(now.Add(time.Second), "guest"), map[string]any{"title": "Mine"})
		wantStatus(t, w.push("owner", op("section", section, hlcAt(now.Add(2*time.Second), "a"), map[string]any{"title": "Theirs"}))[0], "applied")
		w.share(p, false)
		res := w.push("guest", stale)[0]
		if res.Status != "rejected" || res.Row != nil {
			t.Fatalf("stale edit by a guest without access = %s, row %v; want rejected with no row", res.Status, res.Row)
		}
		// With access, the same kind of edit is simply outdated.
		w.share(p, true)
		late := op("section", section, hlcAt(now.Add(time.Second), "guest"), map[string]any{"title": "Mine again"})
		wantStatus(t, w.push("guest", late)[0], "applied")
	})
}

// A new device gets the trash with everything else, so a section restored
// later comes back whole, its document with it, rather than as a row
// holding only deleted_at.
func TestBootstrapHoldsTheTrash(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		w := newWorld(t, d)
		now := time.Now()
		p, section := w.project("Garden"), uuid.NewString()
		w.push("owner",
			op("section", section, hlcAt(now, "a"), newSection(p, "Tomatoes")),
			op("section_update", uuid.NewString(), hlcAt(now, "a"), sectionRow(section, edit(t, 90, "Dig."))),
			op("section", section, hlcAt(now.Add(time.Second), "a"), map[string]any{"deleted_at": now.UTC().Format(time.RFC3339Nano)}),
		)
		snap, err := w.svc.Bootstrap(ctx, w.users["member"], w.ws)
		must(t, err)
		got := map[string]map[string]any{}
		for _, r := range snap.Rows {
			got[r.Entity] = r.Fields
		}
		if got["section"]["title"] != "Tomatoes" || got["section"]["deleted_at"] == nil || got["section_update"]["section_id"] != section {
			t.Fatalf("bootstrap = %v, want the deleted section and its document", got)
		}
	})
}

// checkTree holds the library's sections to a tree: every parent in the
// same project, no section inside itself, and the live ones at most six
// deep, whatever order the moves came in.
func checkTree(t *testing.T, w *world) {
	t.Helper()
	snap, err := w.svc.Bootstrap(context.Background(), w.users["owner"], w.ws)
	must(t, err)
	rows := map[string]map[string]any{}
	for _, r := range snap.Rows {
		if r.Entity == "section" {
			rows[r.ID] = r.Fields
		}
	}
	for id := range rows {
		live, all := 0, 0
		counting := true
		for at := id; at != ""; {
			row := rows[at]
			if row == nil || row["project_id"] != rows[id]["project_id"] {
				t.Fatalf("section %s hangs under %s, which is missing or in another project", id, at)
			}
			if counting = counting && row["deleted_at"] == nil; counting {
				live++
			}
			if all++; all > len(rows) {
				t.Fatalf("section %s is inside itself", id)
			}
			at, _ = row["parent_id"].(string)
		}
		if live > 6 {
			t.Fatalf("section %s is %d deep", id, live)
		}
	}
}
