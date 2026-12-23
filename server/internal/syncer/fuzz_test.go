package syncer_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"math/rand/v2"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// replica is a simulated device: a local copy, an outbox and a clock,
// following the same rules as web/src/lib/sync.
type replica struct {
	f       *fuzz
	role    string
	clock   clock
	rows    map[string]*localRow // entity/id
	outbox  []syncer.Op
	lastSeq int64
	epoch   string
	// kept are the words the device was not let send, which it shows in
	// Recovered text.
	kept map[string]bool
}

type localRow struct {
	entity string
	values map[string]any
	clocks map[string]string
}

func key(entity, id string) string { return entity + "/" + id }

func cut(k string) (entity, rest string) {
	entity, rest, _ = strings.Cut(k, "/")
	return entity, rest
}

func (r *replica) edit(now int64, entity, id string, fields map[string]any) syncer.Op {
	o := op(entity, id, r.clock.tick(now), fields)
	r.apply(entity, id, fields, o.HLC)
	r.outbox = append(r.outbox, o)
	return o
}

func (r *replica) row(entity, id string) *localRow {
	row := r.rows[key(entity, id)]
	if row == nil {
		row = &localRow{entity: entity, values: map[string]any{}, clocks: map[string]string{}}
		r.rows[key(entity, id)] = row
	}
	return row
}

func (r *replica) apply(entity, id string, fields map[string]any, hlc string) {
	row := r.row(entity, id)
	for k, v := range fields {
		row.values[k], row.clocks[k] = v, hlc
	}
}

// applyRemote takes each field only if it is newer than the local one.
func (r *replica) applyRemote(entity, id string, fields map[string]any, clocks map[string]string) {
	row := r.row(entity, id)
	for k, v := range fields {
		// A field nothing has written yet (one only the server sets) has no
		// clock, and the app takes nothing from it, as here.
		if clocks[k] == "" {
			continue
		}
		r.clock.observe(clocks[k])
		if clocks[k] > row.clocks[k] {
			row.values[k], row.clocks[k] = v, clocks[k]
		}
	}
}

// keep puts the words of an op that won't be sent in Recovered text.
func (r *replica) keep(o syncer.Op) {
	if word := r.f.words[o.OpID]; word != nil {
		r.kept[word.text] = true
	}
}

// push sends the whole outbox. A rejected op's fields fall back to the
// server's copy wherever the rejected op was the last local write.
func (r *replica) push(dup bool) {
	if len(r.outbox) == 0 {
		return
	}
	ops := r.outbox
	if dup {
		ops = append(slices.Clone(ops), ops[0])
	}
	res := r.f.w.push(r.role, ops...)
	st := r.f
	for i, x := range res {
		st.did[x.Status]++
		if strings.Contains(x.Message, "inside its own") {
			st.did["loop refused"]++
		}
		if x.Code == syncer.LockedCode {
			st.did["lock refused"]++
		}
		o := ops[i]
		if x.Status == "rejected" || i >= len(r.outbox) {
			continue
		}
		for name := range o.Fields {
			k := key(o.Entity, o.ID) + "/" + name
			if o.HLC > st.newest[k] {
				st.newest[k] = o.HLC
			}
		}
		if x.Row != nil {
			st.did["put elsewhere"]++
			r.applyRemote(o.Entity, o.ID, x.Row.Fields, x.Row.Clocks)
		}
	}
	sent := r.outbox
	r.outbox = nil
	for i, o := range sent {
		if res[i].Status != "rejected" {
			continue
		}
		r.keep(o)
		// Refused with no row to go back to: there is none, or none for them.
		if res[i].Row == nil && res[i].Code == syncer.NotAllowedCode {
			st.did["let go"]++
			if o.Entity == "page" {
				r.letGo(o.ID)
			}
			delete(r.rows, key(o.Entity, o.ID))
			continue
		}
		row := r.rows[key(o.Entity, o.ID)]
		if row == nil {
			continue
		}
		for name := range o.Fields {
			if row.clocks[name] != o.HLC {
				continue
			}
			if res[i].Row == nil || res[i].Row.Clocks[name] == "" {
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
}

// letGo is what a device does when it is told that a page is gone: what it
// had not sent of it goes to Recovered text, and the page and all on it from
// the device.
func (r *replica) letGo(page string) {
	on := func(entity, id string) bool {
		row := r.rows[key(entity, id)]
		return entity == "page" && id == page || row != nil && row.values["page_id"] == page
	}
	r.outbox = slices.DeleteFunc(r.outbox, func(o syncer.Op) bool {
		if !on(o.Entity, o.ID) {
			return false
		}
		r.keep(o)
		return true
	})
	for k := range r.rows {
		if entity, id := cut(k); on(entity, id) && k != key("page", page) {
			delete(r.rows, k)
		}
	}
	delete(r.rows, key("page", page))
}

func (r *replica) pull() {
	t := r.f.w.t
	for {
		var changes *syncer.Changes
		err := r.f.watched(r.role, func() (err error) {
			changes, err = r.f.w.svc.Pull(context.Background(), r.f.w.users[r.role], r.f.w.ws, r.lastSeq)
			return err
		}, func(sees func(entity, id string, fields map[string]any) bool) {
			for _, c := range changes.Changes {
				if c.Gone {
					if c.Entity != "page" || len(c.Fields)+len(c.Clocks) != 0 {
						t.Fatalf("the %s is told more of a page that is gone: %+v", r.role, c)
					}
				} else if !sees(c.Entity, c.ID, c.Fields) {
					t.Fatalf("the %s is sent a %s they may not see: %v%s", r.role, c.Entity, c.Fields, r.f.story(c.ID))
				}
			}
		})
		if apperr.KindOf(err) == apperr.Gone {
			r.f.did["reset"]++
			r.bootstrap()
			return
		}
		must(t, err)
		seq := r.lastSeq
		for _, c := range changes.Changes {
			if c.Seq < seq {
				t.Fatalf("change %d comes after change %d", c.Seq, seq)
			}
			seq = c.Seq
			if c.Gone {
				r.f.did["gone"]++
				r.letGo(c.ID)
				continue
			}
			r.applyRemote(c.Entity, c.ID, c.Fields, c.Clocks)
		}
		if changes.Seq < seq || changes.More && changes.Seq == r.lastSeq {
			t.Fatalf("a pull after %d ends at %d, with more %v", r.lastSeq, changes.Seq, changes.More)
		}
		r.lastSeq = changes.Seq
		if !changes.More {
			return
		}
		r.f.did["more"]++
	}
}

// bootstrap replaces the copy with the server's, then replays the unsent
// outbox on top, as the browser does when a pull answers 410.
func (r *replica) bootstrap() {
	t := r.f.w.t
	var snap *syncer.Snapshot
	must(t, r.f.watched(r.role, func() (err error) {
		snap, err = r.f.w.svc.Bootstrap(context.Background(), r.f.w.users[r.role], r.f.w.ws)
		return err
	}, func(sees func(entity, id string, fields map[string]any) bool) {
		for _, row := range snap.Rows {
			if !sees(row.Entity, row.ID, row.Fields) {
				t.Fatalf("the %s is sent a %s they may not see: %v", r.role, row.Entity, row.Fields)
			}
		}
	}))
	r.rows = map[string]*localRow{}
	for _, row := range snap.Rows {
		r.applyRemote(row.Entity, row.ID, row.Fields, row.Clocks)
	}
	for _, o := range r.outbox {
		fields := map[string]any{}
		for k, raw := range o.Fields {
			var v any
			must(t, json.Unmarshal(raw, &v))
			fields[k] = v
		}
		clocks := map[string]string{}
		for k := range fields {
			clocks[k] = o.HLC
		}
		r.applyRemote(o.Entity, o.ID, fields, clocks)
	}
	r.lastSeq = snap.Seq
}

// live is the replica's rows that are not deleted, as the server would show
// them: rows on a deleted page are hidden with it.
func (r *replica) live() map[string]*localRow {
	out := map[string]*localRow{}
	for k, row := range r.rows {
		if row.values["deleted_at"] != nil {
			continue
		}
		if page, ok := row.values["page_id"].(string); ok {
			if p := r.rows[key("page", page)]; p == nil || p.values["deleted_at"] != nil {
				continue
			}
		}
		out[k] = row
	}
	return out
}

// under are the pages the device has under one, those in the trash too.
func (r *replica) under(page string) []string {
	var out []string
	for next := []string{page}; len(next) > 0; {
		var below []string
		for k, row := range r.rows {
			if _, id := cut(k); row.entity == "page" && slices.Contains(next, fmt.Sprint(row.values["parent_id"])) && !slices.Contains(out, id) {
				below = append(below, id)
			}
		}
		slices.Sort(below)
		out = append(out, below...)
		next = below
	}
	return out
}

// document is what a page's rows on the device come to, as Markdown.
func (r *replica) document(page string) string {
	var updates [][]byte
	for _, row := range r.live() {
		if data, ok := row.values["data"].(string); ok && row.values["page_id"] == page {
			raw, err := base64.StdEncoding.DecodeString(data)
			must(r.f.w.t, err)
			updates = append(updates, raw)
		}
	}
	doc, err := ydoc.Read(updates...)
	must(r.f.w.t, err)
	return ydoc.Markdown(doc)
}

// word is something typed on a page, which must never be lost.
type word struct{ text, page string }

// fuzz is a run of random work by several people on several devices, some of
// them offline, in projects some see and some don't and in everyone's Unfiled.
type fuzz struct {
	w        *world
	rng      *rand.Rand
	devices  []*replica
	projects []string
	pages    []string
	files    []string
	folders  []string
	threads  []string
	template string
	ms       int64
	// did counts what a run exercised, so a run that tests nothing fails.
	did map[string]int
	// newest is the highest HLC of any accepted write to each field, keyed
	// entity/id/field: the value last-writer-wins must keep.
	newest map[string]string
	words  map[string]*word // by the op that sent them
	// purged are the pages that were in the trash when it was emptied, and
	// went with it.
	purged map[string]bool
	client uint64
	last   bool // everyone comes online, and nothing more happens
}

func (f *fuzz) stamp() string { return time.UnixMilli(f.ms).UTC().Format(time.RFC3339Nano) }

func pick[T any](rng *rand.Rand, from []T) T { return from[rng.IntN(len(from))] }

// atMS runs fn with the server's clock at the simulated time, a little behind
// the devices', as a device's clock may be ahead of the server's.
func (f *fuzz) atMS(fn func()) {
	at := time.UnixMilli(f.ms - int64(f.rng.IntN(20))).UTC()
	f.w.svc.SetNow(func() time.Time { return at })
	fn()
	f.w.svc.SetNow(store.Now)
}

// watched runs a read as someone, now and then with a page moved between two
// of its steps, and has check look at what came for anything they could see
// neither before it nor after.
func (f *fuzz) watched(role string, read func() error, check func(sees func(entity, id string, fields map[string]any) bool)) error {
	before := f.sight(role)
	if !f.last && f.rng.IntN(4) == 0 {
		steps := f.rng.IntN(6)
		f.w.svc.SetPause(f.w.t, func(string) {
			if steps--; steps == 0 {
				f.did["moved in a read"]++
				f.script()
			}
		})
	}
	err := read()
	f.w.svc.SetPause(f.w.t, nil)
	if err != nil {
		return err
	}
	after := f.sight(role)
	check(func(entity, id string, fields map[string]any) bool {
		return before(entity, id, fields) || after(entity, id, fields)
	})
	return nil
}

// ids are what a query names, as a set.
func (w *world) ids(query string, args ...any) map[string]bool {
	w.t.Helper()
	rows, err := w.st.DB().QueryContext(context.Background(), rebind(w.st.DB(), query), args...)
	must(w.t, err)
	defer func() { _ = rows.Close() }()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		must(w.t, rows.Scan(&id))
		out[id] = true
	}
	must(w.t, rows.Err())
	return out
}

// sight is what someone may see as the database stands, worked out here from
// the rules themselves and not by the server's own code.
func (f *fuzz) sight(role string) func(entity, id string, fields map[string]any) bool {
	w := f.w
	me := w.users[role]
	guest := len(w.ids("SELECT user_id FROM memberships WHERE library_id = ? AND user_id = ? AND role = 'guest'", w.ws, me)) == 1
	projects := w.ids("SELECT p.id FROM projects p WHERE p.library_id = ? AND (p.owner_id = ? OR p.private = FALSE AND ? OR EXISTS (SELECT 1 FROM project_people x WHERE x.project_id = p.id AND x.user_id = ?))", w.ws, me, !guest, me)
	pages := map[string]bool{}
	for project := range projects {
		maps.Copy(pages, w.ids("SELECT id FROM pages WHERE project_id = ?", project))
	}
	maps.Copy(pages, w.ids("SELECT id FROM pages WHERE library_id = ? AND unfiled_by = ?", w.ws, me))
	everyPage := w.ids("SELECT id FROM pages WHERE library_id = ?", w.ws)
	inProject := func(id any) bool {
		if id == nil || id == "" {
			return !guest
		}
		return projects[fmt.Sprint(id)]
	}
	field := func(table, id, name string) any {
		var val *string
		if err := w.st.DB().QueryRowContext(context.Background(), rebind(w.st.DB(), "SELECT "+name+" FROM "+table+" WHERE id = ?"), id).Scan(&val); err != nil || val == nil {
			return nil
		}
		return *val
	}
	return func(entity, id string, fields map[string]any) bool {
		switch entity {
		case "project":
			return projects[id]
		case "page":
			// One purged since was seen before, or is told as gone.
			return pages[id]
		case "page_template":
			return !guest
		case "folder", "file":
			return inProject(field(entity+"s", id, "project_id"))
		case "file_version":
			return inProject(field("files", fmt.Sprint(field("file_versions", id, "file_id")), "project_id"))
		case "dictionary_word":
			who, project := field("dictionary_words", id, "user_id"), field("dictionary_words", id, "project_id")
			if who == nil && project == nil {
				// Gone for good: the log still says whose it was.
				for in := range w.ids("SELECT scope FROM change_log WHERE library_id = ? AND entity_id = ?", w.ws, id) {
					if mine, personal := strings.CutPrefix(in, "user:"); personal {
						who = mine
					} else {
						project = in
					}
				}
			}
			if who != nil {
				return who == me
			}
			return inProject(project)
		case "library_theme":
			return true
		}
		page := fields["page_id"]
		if page == nil {
			page = field(entity+"s", id, "page_id")
		}
		if page == nil {
			// The row is gone for good: the log still says whose it was.
			for id := range w.ids("SELECT page_id FROM change_log WHERE library_id = ? AND entity_id = ? AND page_id IS NOT NULL", w.ws, id) {
				page = id
			}
		}
		return pages[fmt.Sprint(page)] || !everyPage[fmt.Sprint(page)] && f.purged[fmt.Sprint(page)]
	}
}

// move is a device moving a page with all that it knows to be under it, as the
// app does.
func (f *fuzz) move(dev *replica, page string, project, parent any) {
	var unfiled any
	if project == nil {
		unfiled = f.w.users[dev.role]
	}
	fields := map[string]any{"project_id": project, "unfiled_by": unfiled, "parent_id": parent, "sort_key": fmt.Sprintf("a%d", f.rng.IntN(10))}
	if f.rng.IntN(3) == 0 {
		fields["title"] = fmt.Sprintf("Moved %d", f.rng.IntN(1000)) // kept when the move can't be made
	}
	dev.edit(f.ms, "page", page, fields)
	for _, id := range dev.under(page) {
		if id != page {
			dev.edit(f.ms, "page", id, map[string]any{"project_id": project, "unfiled_by": unfiled})
		}
	}
}

// held is one of some rows that a device has, not in the trash, or "".
func (f *fuzz) held(dev *replica, entity string, from []string) string {
	var have []string
	for _, id := range from {
		if row := dev.rows[key(entity, id)]; row != nil && row.values["deleted_at"] == nil && row.values["sort_key"] != nil {
			have = append(have, id)
		}
	}
	if len(have) == 0 {
		return ""
	}
	return pick(f.rng, have)
}

func (f *fuzz) types(dev *replica, page string) {
	f.client++
	text := fmt.Sprintf("Word%d.", f.client)
	o := dev.edit(f.ms, "page_update", uuid.NewString(), typed(f.w.t, page, 1000+f.client, text))
	f.words[o.OpID] = &word{text, page}
	f.did["typed"]++
}

// act is one thing done on a device, sent or not.
func (f *fuzz) act(dev *replica) {
	rng, me := f.rng, f.w.users[dev.role]
	var trashed any
	if rng.IntN(3) == 0 {
		trashed = f.stamp()
	}
	page := f.held(dev, "page", f.pages)
	project := func() any {
		var have []any
		for _, p := range f.projects {
			if dev.rows[key("project", p)] != nil {
				have = append(have, p)
			}
		}
		if len(have) == 0 || rng.IntN(3) == 0 {
			return nil
		}
		return pick(rng, have)
	}
	switch roll := rng.IntN(100); {
	case page == "" || roll < 14 && len(f.pages) < 40:
		id := uuid.NewString()
		at, parent := project(), any(nil)
		if page != "" && rng.IntN(2) == 0 {
			parent = page
			at = dev.rows[key("page", page)].values["project_id"]
		}
		var unfiled any
		if at == nil {
			unfiled = me
		}
		dev.edit(f.ms, "page", id, merge(newPage(at, parent, fmt.Sprintf("Page %d", len(f.pages))), map[string]any{"created_by": me, "unfiled_by": unfiled}))
		f.pages = append(f.pages, id)
		f.types(dev, id)
		f.did["page"]++
	case roll < 34:
		f.types(dev, page)
	case roll < 52:
		f.did["move"]++
		if to := f.held(dev, "page", f.pages); rng.IntN(2) == 0 && to != page {
			f.move(dev, page, dev.rows[key("page", to)].values["project_id"], to)
			return
		}
		f.move(dev, page, project(), nil)
	case roll < 58:
		f.did["rename"]++
		dev.edit(f.ms, "page", page, map[string]any{"title": pick(rng, []string{"", fmt.Sprintf("Renamed %d", rng.IntN(100))}), "aliases": []any{fmt.Sprintf("Alias %d", rng.IntN(100))}})
	case roll < 64:
		// Often one that is in the trash already, to bring it back.
		if id := pick(rng, f.pages); dev.rows[key("page", id)] != nil {
			f.did["trash"]++
			dev.edit(f.ms, "page", id, map[string]any{"deleted_at": trashed})
		}
	case roll < 67:
		f.did["lock"]++
		// One that is locked is more often unlocked than another locked.
		for _, id := range f.pages {
			if row := dev.rows[key("page", id)]; row != nil && row.values["locked_by"] != nil && rng.IntN(4) > 0 {
				dev.edit(f.ms, "page", id, map[string]any{"locked_by": nil})
				return
			}
		}
		dev.edit(f.ms, "page", page, map[string]any{"locked_by": me})
	case roll < 75:
		// Each device works out the same ID for a field, so they race to make
		// one row; so for a file on a page, and a word in a list.
		name := pick(rng, []string{"home", "born"})
		id := syncer.PageFieldID(page, name)
		f.did["field"]++
		if dev.rows[key("page_field", id)] != nil {
			dev.edit(f.ms, "page_field", id, map[string]any{"value": fmt.Sprintf("Said %d", rng.IntN(100)), "deleted_at": trashed})
			return
		}
		dev.edit(f.ms, "page_field", id, fieldOn(page, name, name, "short_text", fmt.Sprintf("First %d", rng.IntN(100))))
	case roll < 79:
		file := pick(rng, f.files)
		id := pairID(page, file)
		f.did["file on a page"]++
		if dev.rows[key("page_file", id)] != nil {
			dev.edit(f.ms, "page_file", id, map[string]any{"deleted_at": trashed})
			return
		}
		// A second maker names themselves as adding it, and is refused: their
		// device takes the row as the first made it.
		dev.edit(f.ms, "page_file", id, map[string]any{"page_id": page, "file_id": file, "added_by": me, "deleted_at": nil})
	case roll < 86:
		f.did["comment"]++
		if thread := f.heldOn(dev, "page_thread", f.threads); thread != "" && rng.IntN(2) == 0 {
			dev.edit(f.ms, "page_thread", thread, map[string]any{"resolved_at": trashed})
			return
		}
		thread := uuid.NewString()
		for _, o := range threadOn(me, page, thread, uuid.NewString(), fmt.Sprintf("Comment %d", rng.IntN(100)), dev.clock.tick(f.ms)) {
			fields := map[string]any{}
			for name, raw := range o.Fields {
				var v any
				must(f.w.t, json.Unmarshal(raw, &v))
				fields[name] = v
			}
			dev.apply(o.Entity, o.ID, fields, o.HLC)
			dev.outbox = append(dev.outbox, o)
		}
		f.threads = append(f.threads, thread)
	case roll < 92:
		owner := pick(rng, []string{"user_id", "project_id"})
		of := map[string]string{"user_id": me, "project_id": pick(rng, f.projects)}[owner]
		text := pick(rng, []string{"Thaw", "thaw", "Korrin"})
		id := syncer.WordID(f.w.ws, of, text)
		f.did["word"]++
		if dev.rows[key("dictionary_word", id)] != nil {
			dev.edit(f.ms, "dictionary_word", id, map[string]any{"ignored": rng.IntN(2) == 0, "deleted_at": trashed})
			return
		}
		dev.edit(f.ms, "dictionary_word", id, wordIn(owner, of, text, false))
	case roll < 95:
		// Folders move between projects and Library Files, which no guest sees.
		f.did["folder"]++
		id := pick(rng, append(slices.Clone(f.folders), ""))
		if id == "" || dev.rows[key("folder", id)] == nil {
			if len(f.folders) < 5 {
				id = uuid.NewString()
				dev.edit(f.ms, "folder", id, f.w.newFolder(dev.role, project(), "Research"))
				f.folders = append(f.folders, id)
			}
			return
		}
		dev.edit(f.ms, "folder", id, map[string]any{"project_id": project(), "name": fmt.Sprintf("Research %d", rng.IntN(100))})
	case roll < 97:
		if dev.rows[key("page_template", f.template)] != nil {
			f.did["template"]++
			dev.edit(f.ms, "page_template", f.template, map[string]any{"name": fmt.Sprintf("Ship %d", rng.IntN(100))})
			dev.edit(f.ms, "page", page, map[string]any{"template_id": f.template})
		}
	default:
		dev.edit(f.ms, "page", page, map[string]any{"title": " padded "}) // invalid: refused and put back
	}
}

// heldOn is held for rows without a key of their own.
func (f *fuzz) heldOn(dev *replica, entity string, from []string) string {
	for _, id := range slices.Backward(from) {
		if row := dev.rows[key(entity, id)]; row != nil && row.values["page_id"] != nil {
			return id
		}
	}
	return ""
}

// script moves pages through REST, alone or several together, or writes one.
func (f *fuzz) script() {
	if len(f.pages) == 0 {
		return
	}
	role := pick(f.rng, []string{"owner", "member", "other"})
	ctx, user := context.Background(), f.w.users[role]
	id := pick(f.rng, f.pages)
	project := pick(f.rng, append(slices.Clone(f.projects), ""))
	f.atMS(func() {
		var err error
		switch f.rng.IntN(4) {
		case 0:
			_, _, err = f.w.svc.Write(ctx, user, f.w.ws, syncer.Write{Entity: "page", ID: id, Mode: syncer.Update, Fields: fields(map[string]any{"title": fmt.Sprintf("Scripted %d", f.rng.IntN(1000))})})
		case 1:
			_, _, err = f.w.svc.Write(ctx, user, f.w.ws, syncer.Write{Entity: "page", ID: id, Mode: syncer.Update, Fields: fields(map[string]any{"parent_id": pick(f.rng, f.pages)})})
		default:
			m := syncer.PageMove{PageIDs: []string{id}, ProjectID: project}
			if more := pick(f.rng, f.pages); more != id {
				m.PageIDs = append(m.PageIDs, more)
			}
			_, err = f.w.svc.MovePages(ctx, user, f.w.ws, m)
		}
		if err == nil {
			f.did["script"]++
			return
		}
		f.did["script refused"]++
		if apperr.KindOf(err) == 0 {
			f.w.t.Fatal(err)
		}
	})
}

// house does what is done to a library over the devices' heads: who is in what
// project changes, a private one opens and closes, the trash is emptied and the
// log cut short.
func (f *fuzz) house() {
	ctx, w := context.Background(), f.w
	switch f.rng.IntN(6) {
	case 0, 1:
		f.did["role"]++
		w.gives(pick(f.rng, []string{"guest", "other"}), pick(f.rng, f.projects), pick(f.rng, []string{"", "reader", "commenter", "editor", "editor"}))
	case 2, 3:
		project := f.projects[1+f.rng.IntN(len(f.projects)-1)]
		_, _, private := w.ownerOf(project)
		var keep []string
		if f.rng.IntN(2) == 0 {
			keep = []string{w.users["member"]}
		}
		f.did["private"]++
		must(w.t, w.svc.SetPrivate(ctx, w.users["owner"], w.ws, project, !private, keep))
	case 4:
		// What is in the trash is a month old all at once.
		f.did["purge"]++
		was := w.ids("SELECT id FROM pages WHERE library_id = ?", w.ws)
		later := time.Now().Add((syncer.TrashDays*24 + 1) * time.Hour).UTC()
		trash := w.ids("SELECT id FROM pages WHERE library_id = ? AND deleted_at IS NOT NULL", w.ws)
		w.svc.SetNow(func() time.Time { return later })
		_, err := w.svc.Purge(ctx)
		w.svc.SetNow(store.Now)
		must(w.t, err)
		is := w.ids("SELECT id FROM pages WHERE library_id = ?", w.ws)
		for id := range was {
			if !is[id] {
				if !trash[id] {
					w.t.Fatalf("the purge took %s, which was not in the trash", id)
				}
				f.purged[id] = true
				f.did["purged"]++
			}
		}
		// A row that went can be made again, and starts over.
		left := map[string]map[string]bool{}
		for k := range f.newest {
			entity, rest := cut(k)
			id, _ := cut(rest)
			if left[entity] == nil {
				left[entity] = w.ids("SELECT id FROM "+entity+"s WHERE library_id = ?", w.ws)
			}
			if !left[entity][id] {
				delete(f.newest, k)
			}
		}
	case 5:
		f.did["log cut"]++
		_, err := w.svc.Compact(ctx, time.Now().Add(syncer.LogKeep+time.Hour))
		must(w.t, err)
	}
}

func TestConvergence(t *testing.T) {
	rounds := 1200
	if s := os.Getenv("PRESTON_FUZZ_ROUNDS"); s != "" {
		rounds, _ = strconv.Atoi(s)
	}
	seeds := []uint64{1, 2, 3, 4}
	if n, _ := strconv.ParseUint(os.Getenv("PRESTON_FUZZ_SEEDS"), 10, 64); n > 0 {
		seeds = seeds[:0]
		for seed := range n {
			seeds = append(seeds, seed+1)
		}
	}
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		did := map[string]int{}
		for _, seed := range seeds {
			t.Run(fmt.Sprintf("seed %d", seed), func(t *testing.T) {
				for what, n := range converge(t, d, seed, rounds) {
					did[what] += n
				}
			})
		}
		for _, what := range []string{"applied", "rejected", "duplicate", "reset", "gone", "more", "let go", "put elsewhere", "loop refused", "lock refused", "typed", "page",
			"move", "rename", "trash", "lock", "field", "file on a page", "comment", "word", "folder", "template", "role", "private", "purge", "purged", "log cut",
			"script", "script refused", "moved in a read"} {
			if did[what] == 0 && rounds*len(seeds) >= 4000 {
				t.Errorf("the runs never did %q: %v", what, did)
			}
		}
	})
}

func converge(t *testing.T, d *db.DB, seed uint64, rounds int) map[string]int {
	ctx := context.Background()
	w := newWorld(t, d)
	w.joins("other", "member")
	f := &fuzz{w: w, rng: rand.New(rand.NewPCG(seed, 99)), ms: time.Now().Add(-30 * time.Second).UnixMilli(),
		did: map[string]int{}, newest: map[string]string{}, words: map[string]*word{}, purged: map[string]bool{}, client: 1}
	if seed%2 == 0 {
		syncer.SetMaxPull(t, 3000) // an answer ends after a few rows
	}
	for _, c := range [][2]string{{"owner", "owner"}, {"owner", "laptop"}, {"member", "member"}, {"other", "other"}, {"other", "phone"}, {"guest", "guest"}} {
		f.devices = append(f.devices, &replica{f: f, role: c[0], clock: clock{node: c[1]}, rows: map[string]*localRow{}, kept: map[string]bool{}})
	}
	first := f.devices[0]
	for i := range 3 {
		p := uuid.NewString()
		first.edit(f.ms, "project", p, newProject(fmt.Sprintf("Project %d", i)))
		f.projects = append(f.projects, p)
	}
	f.template = uuid.NewString()
	first.edit(f.ms, "page_template", f.template, map[string]any{"name": "Ship", "color": "blue", "fields": []any{}, "body": "", "sort_key": "a0", "deleted_at": nil})
	first.push(false)
	for i := range 2 {
		up, err := w.svc.CreateFile(ctx, w.users["owner"], w.ws, syncer.NewFile{ProjectID: f.projects[0], Name: fmt.Sprintf("map-%d.png", i), Mime: "image/png", StorageKey: uuid.NewString(), Size: 1}, syncer.Limits{})
		must(t, err)
		f.files = append(f.files, up.File.ID)
	}
	offline := make([]bool, len(f.devices))
	for range rounds {
		f.ms += int64(f.rng.IntN(5)) // devices often act in the same millisecond
		i := f.rng.IntN(len(f.devices))
		dev := f.devices[i]
		switch roll := f.rng.IntN(100); {
		case roll < 8:
			offline[i] = !offline[i]
		case roll < 24 && !offline[i]:
			dev.push(f.rng.IntN(4) == 0)
		case roll < 40 && !offline[i]:
			dev.pull()
		case roll < 44:
			f.script()
		case roll < 47:
			f.house()
		default:
			f.act(dev)
		}
	}
	// Everyone comes online and syncs; a second round catches changes pushed
	// after an earlier device pulled.
	f.last = true
	for range 2 {
		for _, dev := range f.devices {
			dev.push(false)
			dev.pull()
		}
	}
	checkTree(t, w)
	f.checkWords()
	f.checkNewest()
	for n, dev := range f.devices {
		f.checkDevice(n, dev)
	}
	return f.did
}

// story is what the log says of a row, for a run that failed.
func (f *fuzz) story(id string) string {
	d := f.w.st.DB()
	rows, err := d.QueryContext(context.Background(), rebind(d, "SELECT seq, entity, COALESCE(scope, ''), moved, data FROM change_log WHERE library_id = ? AND entity_id = ? ORDER BY seq"), f.w.ws, id)
	if err != nil {
		return err.Error()
	}
	defer func() { _ = rows.Close() }()
	var out strings.Builder
	for rows.Next() {
		var seq int64
		var entity, scope, data string
		var moved bool
		if err := rows.Scan(&seq, &entity, &scope, &moved, &data); err != nil {
			return err.Error()
		}
		fmt.Fprintf(&out, "\n %d %s in %s, moved %t: %s", seq, entity, scope, moved, data)
	}
	return out.String()
}

// checkWords fails the run where something someone typed is nowhere: on the
// page, or with who typed it, or gone with a page that was a month in the trash.
func (f *fuzz) checkWords() {
	t := f.w.t
	bodies, there := map[string]string{}, f.w.ids("SELECT id FROM pages WHERE library_id = ?", f.w.ws)
	kept := map[string]bool{}
	for _, dev := range f.devices {
		maps.Copy(kept, dev.kept)
	}
	recovered := 0
	for _, typed := range f.words {
		if kept[typed.text] {
			recovered++
			continue
		}
		if !there[typed.page] {
			if !f.purged[typed.page] {
				t.Fatalf("%s was typed on %s, which is nowhere", typed.text, typed.page)
			}
			continue
		}
		body, ok := bodies[typed.page]
		if !ok {
			must(t, f.w.st.DB().QueryRowContext(context.Background(), rebind(f.w.st.DB(), "SELECT body FROM pages WHERE id = ?"), typed.page).Scan(&body))
			bodies[typed.page] = body
		}
		if !strings.Contains(body, typed.text) {
			t.Fatalf("%s is lost from %s: %q", typed.text, typed.page, body)
		}
	}
	if recovered == 0 || recovered > len(f.words)/2 {
		t.Fatalf("%d of %d words were not taken", recovered, len(f.words))
	}
}

// movedByServer are the fields the server may set after the newest write a
// device made: where a page is, what a new one could not be given, what follows
// from a lock, and a word that was for a list its writer no longer has.
func movedByServer(entity, name string) bool {
	return entity == "dictionary_word" || slices.Contains([]string{"parent_id", "project_id", "unfiled_by", "sort_key", "template_id", "locked_at"}, name)
}

// checkNewest fails the run where a field holds an older write than the newest
// that was taken.
func (f *fuzz) checkNewest() {
	t := f.w.t
	server := map[string]*localRow{}
	for role := range f.w.users {
		for k, row := range f.view(role).rows {
			server[k] = row
		}
	}
	contested := 0
	for k, want := range f.newest {
		entity, rest := cut(k)
		id, name := cut(rest)
		row := server[key(entity, id)]
		if row == nil {
			continue // gone for good
		}
		if got := row.clocks[name]; got != want && (got < want || !movedByServer(entity, name) && !strings.HasSuffix(got, "-api") && !strings.HasSuffix(got, "-server")) {
			t.Fatalf("%s keeps the write from %s, but the newest accepted write was %s", k, got, want)
		}
		contested++
	}
	if contested < 100 {
		t.Fatalf("only %d fields to look at", contested)
	}
}

// view is what a new device of someone's would hold.
func (f *fuzz) view(role string) *replica {
	fresh := &replica{f: f, role: role, rows: map[string]*localRow{}}
	snap, err := f.w.svc.Bootstrap(context.Background(), f.w.users[role], f.w.ws)
	must(f.w.t, err)
	for _, row := range snap.Rows {
		fresh.applyRemote(row.Entity, row.ID, row.Fields, row.Clocks)
	}
	return fresh
}

// checkDevice fails the run where a device does not hold what a new one of the
// same person's would, page for page and word for word.
func (f *fuzz) checkDevice(n int, dev *replica) {
	t := f.w.t
	fresh := f.view(dev.role)
	sees := f.sight(dev.role)
	for k, row := range dev.rows {
		entity, id := cut(k)
		if !sees(entity, id, row.values) && row.values["deleted_at"] == nil {
			t.Fatalf("device %d (%s) still holds %s, which they may not see: %v%s%s", n, dev.role, k, row.values, f.story(id), f.story(fmt.Sprint(row.values["page_id"])))
		}
	}
	want, have := fresh.live(), dev.live()
	for k, w := range want {
		entity, id := cut(k)
		if entity == "page_update" {
			continue // merged with others as they are; the documents are compared
		}
		h := have[k]
		if h == nil {
			t.Fatalf("device %d (%s) lacks %s: %v%s", n, dev.role, k, w.values, f.story(id))
		}
		if !reflect.DeepEqual(plain(h.values), plain(w.values)) || !reflect.DeepEqual(h.clocks, w.clocks) {
			t.Fatalf("device %d (%s) differs from the server on %s:\n device %v %v\n server %v %v%s", n, dev.role, k, h.values, h.clocks, w.values, w.clocks, f.story(id))
		}
		if entity == "page" {
			if got := dev.document(id); got != w.values["body"] || got != fresh.document(id) {
				t.Fatalf("device %d (%s) reads %s as %q, and the server says %q", n, dev.role, k, got, w.values["body"])
			}
		}
	}
	for k, h := range have {
		if entity, id := cut(k); entity != "page_update" && want[k] == nil {
			t.Fatalf("device %d (%s) has %s, which the server doesn't: %v at %v%s", n, dev.role, k, h.values, h.clocks, f.story(id))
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
