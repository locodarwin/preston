package syncer

// Making an import: which row of the export becomes which here, worked out before anything
// is written, and shown to whoever imports; then all of it in one transaction.

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/notename"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

// ImportInto says where an import goes.
type ImportInto struct {
	// Subnotebook takes all of it, or with none the notebook does: its subnotebooks beside
	// those there, and what is in none in the person's Unfiled.
	Subnotebook string `json:"subnotebook"`
	// Update changes what an earlier import made, or what the export was made of, rather
	// than to make all of it again.
	Update bool `json:"update"`
	// Mine says that whoever made the export is who imports it, by another name perhaps, as
	// when notes move from one Preston to another: what they said there is theirs here.
	Mine bool `json:"mine"`
}

// Keeper keeps the bytes of files.
type Keeper interface {
	Save(r io.Reader, max int64) (key string, size int64, head []byte, err error)
	Remove(key string) error
}

// planned is a row that an import makes or changes.
type planned struct {
	in *inRow
	e  *entity
	r  *row
	// was is the row that is there, for one that changes, and fields what of it does.
	was    *row
	fields []string
	text   *noteText
	made   time.Time
	last   time.Time
}

// importPlan is what an import is going to do.
type importPlan struct {
	s          *Service
	f          *ImportFile
	v          *viewer
	q          querier
	notebookID string
	personal   bool
	into       ImportInto
	limits     Limits
	now        time.Time
	me         string // the person's name
	members    map[string]bool

	// ids are the IDs here of what the export names, by those there.
	ids map[string]string
	// there are the rows here that stand for those of the export, by the IDs there.
	there map[string]*row
	// nth is which copy this is.
	nth   int
	makes []*planned
	edits []*planned
	// placed is where each note is that something may be under or on.
	placed map[string]*row
	// aside are the notes made because one here says something else.
	aside, same int
	bytes       int64
	notices     []string
	counted     map[string]int
}

func (p *importPlan) count(what string) {
	if p.counted == nil {
		p.counted = map[string]int{}
	}
	p.counted[what]++
}

func (s *Service) planImport(ctx context.Context, q querier, v *viewer, notebookID string, f *ImportFile, into ImportInto, limits Limits, now time.Time) (*importPlan, error) {
	d := s.st.DB()
	p := &importPlan{s: s, f: f, v: v, q: q, notebookID: notebookID, into: into, limits: limits, now: now,
		ids: map[string]string{f.about.Notebook.ID: notebookID}, there: map[string]*row{}, placed: map[string]*row{}, members: map[string]bool{}}
	if into.Subnotebook != "" {
		r, err := loadRow(ctx, q, d.Dialect, entities["subnotebook"], into.Subnotebook)
		if err != nil {
			return nil, err
		}
		if !r.exists || r.notebookID != notebookID || r.values["deleted_at"] != nil || !v.sees(scope(r.id)) {
			return nil, noSuch(entities["subnotebook"])
		}
		if err := v.mayWriteIn(entities["note"], scope(r.id), authz.All, nil); err != nil {
			return nil, rejectionError(err)
		}
	} else if !v.inNotebook() {
		return nil, apperr.New(apperr.Forbidden, "Choose a subnotebook to import into: guests can't add to the notebook itself.")
	}
	if err := q.QueryRowContext(ctx, rebind(d.Dialect, "SELECT is_personal FROM notebooks WHERE id = ?"), notebookID).Scan(&p.personal); err != nil {
		return nil, err
	}
	if err := q.QueryRowContext(ctx, rebind(d.Dialect, "SELECT name FROM users WHERE id = ?"), v.userID).Scan(&p.me); err != nil {
		return nil, err
	}
	people, err := queryIDs(ctx, q, rebind(d.Dialect, "SELECT user_id FROM memberships WHERE notebook_id = ?"), notebookID)
	if err != nil {
		return nil, err
	}
	for _, id := range people {
		p.members[id] = true
	}
	if err := p.findCopy(ctx); err != nil {
		return nil, err
	}
	if into.Update {
		if err := p.match(ctx); err != nil {
			return nil, err
		}
	}
	steps := []func(context.Context) error{p.subnotebooks, p.templates, p.notes, p.onNotes, p.folders, p.files, p.noteFiles, p.words, p.searches, p.favorites, p.themes, p.texts}
	for _, step := range steps {
		if err := step(ctx); err != nil {
			return nil, err
		}
	}
	return p, nil
}

// each runs a query over many IDs, some at a time.
func (p *importPlan) each(ids []string, query func(marks string, args []any) error) error {
	for chunk := range slices.Chunk(ids, 500) {
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := query(marks(len(args)), args); err != nil {
			return err
		}
	}
	return nil
}

// findCopy finds which copy of the export this is: the first whose IDs are all free.
func (p *importPlan) findCopy(ctx context.Context) error {
	d := p.s.st.DB()
	for p.nth = 1; ; p.nth++ {
		taken := false
		for _, name := range syncOrder {
			var ids []string
			for _, r := range p.f.rows[name] {
				ids = append(ids, importedID(p.notebookID, r.id, p.nth))
			}
			err := p.each(ids, func(marks string, args []any) error {
				if taken {
					return nil
				}
				var n int
				err := p.q.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM "+entities[name].table+" WHERE id IN ("+marks+")"), args...).Scan(&n)
				taken = n > 0
				return err
			})
			if err != nil {
				return err
			}
			if taken {
				break
			}
		}
		if !taken {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
	}
}

// matchBack is how many copies a note here may have been in the notebook that the export is
// from, for one that comes back from there to be found.
const matchBack = 5

// match finds what is here already of the export: the row it was made of itself, what an
// earlier import made of it, or the one that it is an import of. One in the trash, or that
// the person may not change, is not there.
func (p *importPlan) match(ctx context.Context) error {
	d := p.s.st.DB()
	for _, name := range syncOrder {
		e := entities[name]
		rows := p.f.rows[name]
		if len(rows) == 0 {
			continue
		}
		stands := map[string]string{} // the ID here that may stand for one there
		var ids []string
		add := func(id, for_ string) {
			if stands[id] == "" {
				stands[id] = for_
				ids = append(ids, id)
			}
		}
		for _, r := range rows {
			add(r.was, r.id)
			for n := p.nth - 1; n > 0 && n > p.nth-20; n-- {
				add(importedID(p.notebookID, r.id, n), r.id)
			}
		}
		if from := p.f.about.Notebook.ID; from != p.notebookID {
			own, err := queryIDs(ctx, p.q, rebind(d.Dialect, "SELECT id FROM "+e.table+" WHERE notebook_id = ? AND deleted_at IS NULL"), p.notebookID)
			if err != nil {
				return err
			}
			there := map[string]bool{}
			for _, r := range rows {
				there[r.id] = true
			}
			for _, id := range own {
				for n := 1; n <= matchBack; n++ {
					if of := importedID(from, id, n); there[of] {
						add(id, of)
					}
				}
			}
		}
		found := map[string]*row{}
		err := p.each(ids, func(marks string, args []any) error {
			list, err := queryRows(ctx, p.q, d.Dialect, e, " WHERE id IN ("+marks+") AND deleted_at IS NULL", args...)
			for _, r := range list {
				found[r.id] = r
			}
			return err
		})
		if err != nil {
			return err
		}
		scopes, err := scopesOf(ctx, p.q, d.Dialect, e, slices.Collect(maps.Values(found)))
		if err != nil {
			return err
		}
		of := map[string]*inRow{}
		for _, r := range rows {
			of[r.id] = r
		}
		for _, id := range ids {
			r, at := found[id], stands[id]
			if r == nil || p.there[at] != nil || r.notebookID != p.notebookID || !p.mayChange(e, r, scopes[id]) {
				continue
			}
			if e.parent != "" {
				above := p.there[text(of[at].row, e.parent)]
				if above == nil || above.id != text(r, e.parent) {
					continue
				}
			}
			p.there[at], p.ids[at] = r, id
		}
	}
	return nil
}

// mayChange says whether the person may write to a row that is here.
func (p *importPlan) mayChange(e *entity, r *row, in scope) bool {
	if e.adminsOnly && !authz.Can(p.v.role, authz.ManageMembers) {
		return false
	}
	return p.v.sees(in) && p.v.mayWriteIn(e, in, e.needs(), nil) == nil
}

// clockFor is the clock that a field comes with: that of when it was last written, so that
// it shows the date it had, but never one from the future.
func (p *importPlan) clockFor(in *inRow, name string) string {
	if name == "deleted_at" {
		return serverHLC(p.now) // an earlier copy may have been deleted under this ID
	}
	if in != nil {
		clock := in.row.clocks[name]
		if clock == "" && in.clocked {
			return "" // nobody ever wrote it
		}
		if clock != "" && checkHLC(clock, p.now) == nil && !isAhead(clock, p.now) {
			return clock
		}
		at := in.changed
		if name == "created_by" || name == "author_id" || at.IsZero() {
			at = in.made
		}
		if p.isPast(at) {
			return serverHLC(at)
		}
	}
	return serverHLC(p.now)
}

func (p *importPlan) isPast(at time.Time) bool { return at.Year() >= 1970 && !at.After(p.now) }

// one plans a row: to make it, or to change the one that is here where the export says
// something newer. values are its fields as they are to be here.
func (p *importPlan) one(e *entity, in *inRow, id string, values map[string]any) *planned {
	now := &planned{in: in, e: e, r: &row{id: id, notebookID: p.notebookID, values: values, clocks: map[string]string{}}, made: p.now, last: p.now}
	for i := range e.fields {
		name := e.fields[i].name
		if clock := p.clockFor(in, name); clock != "" {
			now.r.clocks[name] = clock
		}
		now.fields = append(now.fields, name)
	}
	if in != nil && p.isPast(in.made) {
		now.made, now.last = in.made.UTC(), in.made.UTC()
		if p.isPast(in.changed) && in.changed.After(in.made) {
			now.last = in.changed.UTC()
		}
	}
	p.makes = append(p.makes, now)
	return now
}

// stays are the fields that an import never changes of what is here: where it is, whose,
// and who sees it.
var stays = []string{"subnotebook_id", "unfiled_by", "parent_id", "folder_id", "private", "sort_key"}

// edit plans what an export changes of a row that is here: what was written there later.
func (p *importPlan) edit(e *entity, in *inRow, was *row, values map[string]any) {
	now := &planned{in: in, e: e, was: was, r: &row{id: was.id, notebookID: p.notebookID, values: values}, made: p.now, last: p.now}
	if e.owner != "" && text(was, e.owner) != p.v.userID {
		p.same++
		return
	}
	for i := range e.fields {
		f := &e.fields[i]
		how := exchanged[e.name][f.name]
		if how != kept && how != named || f.immutable || f.serverSet || slices.Contains(stays, f.name) {
			continue
		}
		clock := in.row.clocks[f.name]
		if checkHLC(clock, p.now) == nil && clock > was.clocks[f.name] && !sameValue(was.values[f.name], values[f.name]) {
			now.fields = append(now.fields, f.name)
		}
	}
	if len(now.fields) == 0 {
		p.same++
		return
	}
	p.edits = append(p.edits, now)
}

// values are a row's fields as the export has them, with the IDs and the people here.
func (p *importPlan) values(in *inRow) map[string]any {
	out := map[string]any{}
	for i := range in.e.fields {
		f := &in.e.fields[i]
		val := in.row.values[f.name]
		switch exchanged[in.e.name][f.name] {
		case kept:
			val = renameKept(in.e, f.name, val, p.ids)
		case named:
			id, _ := val.(string)
			val = nilIfEmpty(p.ids[id])
		case person:
			if val = any(p.v.userID); in.row.values[f.name] == nil && !f.required && f.kind != kUser {
				val = nil
			}
		case owned:
			if val != nil {
				val = p.v.userID
			}
		case let:
			val = nil
		}
		out[f.name] = val
	}
	return out
}

func (p *importPlan) fresh(in *inRow) string { return importedID(p.notebookID, in.id, p.nth) }

// asNotes says whether each subnotebook of the export becomes a note: one that goes into a
// subnotebook with others.
func (p *importPlan) asNotes() bool {
	return p.into.Subnotebook != "" && len(p.f.rows["subnotebook"]) > 1
}

func (p *importPlan) subnotebooks(ctx context.Context) error {
	for _, in := range p.f.rows["subnotebook"] {
		if p.into.Subnotebook != "" {
			p.ids[in.id] = p.into.Subnotebook
			continue
		}
		values := func() map[string]any {
			v := p.values(in)
			v["owner_id"] = p.v.userID
			if p.personal {
				v["private"] = false
			}
			return v
		}
		if was := p.there[in.id]; was != nil {
			p.edit(in.e, in, was, values())
			continue
		}
		id := p.fresh(in)
		if p.isExporters(nil) && isDaily(in.was, p.f.about.Notebook.ID, p.f.about.By.ID) {
			// Theirs, for the days to come too, unless they have one here.
			own, was, err := p.daily(ctx, in.e, func(try int) string { return DailySubnotebookID(p.notebookID, p.v.userID, try) })
			if err != nil {
				return err
			}
			if own != "" {
				id = own
			} else if was != nil && p.into.Update {
				p.there[in.id], p.ids[in.id] = was, was.id
				p.edit(in.e, in, was, values())
				continue
			}
		}
		p.ids[in.id] = id
		p.one(in.e, in, id, values())
	}
	return nil
}

// isExporters says whether a row is of whoever made the export. Their daily notes become
// the importer's, who is the same person as a rule, and otherwise was given them.
func (p *importPlan) isExporters(in *inRow) bool {
	if in == nil {
		return p.f.about.By.ID != ""
	}
	who := text(in.row, "created_by")
	return who == "" || who == p.f.about.By.ID
}

// daily is the first ID that a daily row of the person's can have, or the row they have.
func (p *importPlan) daily(ctx context.Context, e *entity, id func(try int) string) (string, *row, error) {
	d := p.s.st.DB()
	for try := 1; try <= dailyTries; try++ {
		r, err := loadRow(ctx, p.q, d.Dialect, e, id(try))
		if err != nil {
			return "", nil, err
		}
		if r.exists {
			if r.notebookID == p.notebookID && !isEmptied(e, r) && p.v.sees(ownScope(e, r)) {
				if r.values["deleted_at"] != nil {
					return "", nil, nil
				}
				return "", r, nil
			}
			continue
		}
		if gone, err := isGoneDay(ctx, p.q, d.Dialect, r.id); err != nil || !gone {
			return r.id, nil, err
		}
	}
	return "", nil, nil
}

func (p *importPlan) templates(ctx context.Context) error {
	e := entities["note_template"]
	list := p.f.rows[e.name]
	if len(list) == 0 {
		return nil
	}
	if !p.v.inNotebook() {
		p.count("Templates stay behind, since guests have none.")
		return nil
	}
	own, err := listRows(ctx, p.q, p.s.st.DB().Dialect, e, p.notebookID)
	if err != nil {
		return err
	}
	n := len(own)
	for _, in := range list {
		values := p.values(in)
		if was := p.there[in.id]; was != nil {
			p.edit(e, in, was, values)
			continue
		}
		// One that says the same is as good: every notebook starts with a few.
		i := slices.IndexFunc(own, func(r *row) bool {
			for _, name := range []string{"name", "color", "fields", "body", "tags"} {
				if !sameValue(r.values[name], values[name]) {
					return false
				}
			}
			return true
		})
		if i >= 0 {
			p.ids[in.id] = own[i].id
			continue
		}
		if n++; n > maxNoteTemplates {
			p.count("%d templates stay behind: a notebook has 200 at most.")
			continue
		}
		p.ids[in.id] = p.fresh(in)
		p.one(e, in, p.ids[in.id], values)
	}
	return nil
}

func (p *importPlan) notes(ctx context.Context) error {
	e := entities["note"]
	// A note names its picture, which comes after it.
	for _, in := range p.f.rows["note_attachment"] {
		if p.there[in.id] == nil {
			p.ids[in.id] = p.fresh(in)
		}
	}
	tops := map[string]string{} // the note that a subnotebook became
	if p.asNotes() {
		for _, sub := range p.f.rows["subnotebook"] {
			in := &inRow{e: e, id: drawnID("subnotebook as a note\n" + sub.id), made: sub.made, changed: sub.changed,
				row: &row{values: map[string]any{}, clocks: map[string]string{}}}
			values := map[string]any{"subnotebook_id": p.into.Subnotebook, "created_by": p.v.userID, "changed_by": p.v.userID,
				"title": sub.row.values["name"], "icon": sub.row.values["icon"], "body": "", "aliases": jsonText("[]"), "tags": jsonText("[]"),
				"sort_key": sub.row.values["sort_key"]}
			for _, name := range []string{"unfiled_by", "parent_id", "day", "template_id", "picture_id", "pinned_at", "archived_at", "locked_by", "locked_at"} {
				values[name] = nil
			}
			id := p.fresh(in)
			tops[sub.id] = id
			n := p.one(e, in, id, values)
			p.placed[id] = n.r
			if about := text(sub.row, "description"); about != "" {
				doc := ydoc.Parse(about)
				update, err := ydoc.Replace(nil, doc, freshClient())
				if err != nil {
					return err
				}
				in.text = &noteText{update: update, md: writeBody(doc)}
				n.text = in.text
			}
		}
	}
	list := p.f.rows[e.name]
	byID := map[string]*row{}
	rows := make([]*row, len(list))
	of := map[string]*inRow{}
	for i, in := range list {
		rows[i], of[in.id], byID[in.id] = in.row, in, in.row
	}
	deep := func(r *row) int {
		n := 1
		for at := byID[text(r, "parent_id")]; at != nil; at = byID[text(at, "parent_id")] {
			n++
		}
		return n
	}
	days := map[string]bool{}
	for _, r := range parentsFirst(rows) {
		in := of[r.id]
		if was := p.there[in.id]; was != nil {
			p.placed[was.id] = was
			p.edit(e, in, was, p.values(in))
			continue
		}
		values := p.values(in)
		parent := text(r, "parent_id")
		if parent != "" && len(tops) > 0 && deep(r) >= maxNoteDeep {
			parent = text(byID[parent], "parent_id")
		}
		above := p.placed[p.ids[parent]]
		if above == nil {
			above = p.placed[tops[text(r, "subnotebook_id")]]
		}
		switch {
		case above != nil:
			values["parent_id"] = above.id
			values["subnotebook_id"], values["unfiled_by"] = above.values["subnotebook_id"], above.values["unfiled_by"]
		case p.into.Subnotebook != "":
			values["subnotebook_id"], values["unfiled_by"] = p.into.Subnotebook, nil
		case values["subnotebook_id"] == nil:
			values["unfiled_by"] = p.v.userID
		default:
			values["unfiled_by"] = nil
		}
		if above == nil {
			values["parent_id"] = nil
		}
		if values["locked_by"] == nil {
			values["locked_at"] = nil
		} else if values["locked_at"] == nil {
			values["locked_at"] = p.now
		}
		id := p.fresh(in)
		if day := text(r, "day"); day != "" {
			own, was := "", (*row)(nil)
			var err error
			if p.isExporters(in) && !days[day] {
				if own, was, err = p.daily(ctx, e, func(try int) string { return DayNoteID(p.notebookID, p.v.userID, day, try) }); err != nil {
					return err
				}
			}
			days[day] = true
			switch {
			case own != "":
				id = own
			case was != nil && p.into.Update && p.mayChange(e, was, ownScope(e, was)):
				p.there[in.id], p.ids[in.id], p.placed[was.id] = was, was.id, was
				p.edit(e, in, was, p.values(in))
				continue
			default:
				// They have a note for that day, so this is an ordinary one.
				values["day"] = nil
				if names := notename.OfDay(day); text(r, "title") == "" && len(names) > 0 {
					values["title"] = names[0]
				}
				p.count("%d daily notes become ordinary ones, called by their day: you have a note for that day here, or they are someone else's.")
			}
		}
		p.ids[in.id] = id
		n := p.one(e, in, id, values)
		n.text = in.text
		p.placed[id] = n.r
	}
	return nil
}

var mentions = regexp.MustCompile(`@\[([^\]\n]{1,100})\]\(user:([A-Za-z0-9-]{1,64})\)`)

// isMe says whether someone in the export is whoever imports it. On another Preston they
// have another ID, and go by the same name.
func (p *importPlan) isMe(id string) bool {
	return id == p.v.userID || p.into.Mine && id == p.f.about.By.ID || p.f.about.People[id] != "" && p.f.about.People[id] == p.me
}

// onNotes plans what is on the notes, but for the files they link to.
func (p *importPlan) onNotes(context.Context) error {
	for _, name := range []string{"note_attachment", "note_thread", "note_comment", "note_field", "note_drawing", "drawing_shape"} {
		e := entities[name]
		list := p.f.rows[name]
		// A shape may join one that comes after it, so all have their IDs first.
		for _, in := range list {
			if p.there[in.id] != nil {
				continue
			}
			id := p.fresh(in)
			if field := text(in.row, "field_id"); name == "note_field" && field != "" {
				id = NoteFieldID(p.ids[text(in.row, "note_id")], field)
			}
			p.ids[in.id] = id
		}
		made := map[string]bool{}
		for _, in := range list {
			values := p.values(in)
			if was := p.there[in.id]; was != nil {
				p.edit(e, in, was, values)
				continue
			}
			id := p.ids[in.id]
			if values["note_id"] == nil || made[id] {
				continue
			}
			made[id] = true
			switch name {
			case "note_attachment":
				p.bytes += int64(p.f.files[in.path].UncompressedSize64)
			case "note_comment":
				values["body"] = p.comment(in, text(&row{values: values}, "body"))
			}
			p.one(e, in, id, values)
		}
	}
	return p.takenFields()
}

// takenFields has the template's fields that a note here has already changed rather than
// made again: its ID says what it is of, whoever made it.
func (p *importPlan) takenFields() error {
	if !p.into.Update {
		return nil
	}
	return p.taken("note_field")
}

// taken turns the making of rows whose IDs are here already into a change of those.
func (p *importPlan) taken(name string) error {
	e := entities[name]
	var ids []string
	for _, n := range p.makes {
		if n.e == e {
			ids = append(ids, n.r.id)
		}
	}
	here := map[string]*row{}
	err := p.each(ids, func(marks string, args []any) error {
		list, err := queryRows(context.Background(), p.q, p.s.st.DB().Dialect, e, " WHERE id IN ("+marks+")", args...)
		for _, r := range list {
			here[r.id] = r
		}
		return err
	})
	if err != nil {
		return err
	}
	p.makes = slices.DeleteFunc(p.makes, func(n *planned) bool {
		was := here[n.r.id]
		if n.e != e || was == nil {
			return false
		}
		if was.values["deleted_at"] == nil {
			p.edit(e, n.in, was, n.r.values)
			return true
		}
		// It was taken away here. It comes back as the export has it.
		back := &planned{in: n.in, e: e, was: was, r: n.r, fields: []string{"deleted_at"}, made: p.now, last: p.now}
		for i := range e.fields {
			if f := &e.fields[i]; !f.immutable && f.name != "deleted_at" && !sameValue(was.values[f.name], n.r.values[f.name]) {
				back.fields = append(back.fields, f.name)
			}
		}
		p.edits = append(p.edits, back)
		return true
	})
	return nil
}

// comment is a comment's text as the importer's own: what someone else said says who did.
func (p *importPlan) comment(in *inRow, body string) string {
	body = mentions.ReplaceAllStringFunc(body, func(at string) string {
		m := mentions.FindStringSubmatch(at)
		switch {
		case p.isMe(m[2]):
			return "@[" + m[1] + "](user:" + p.v.userID + ")"
		case p.members[m[2]]:
			return at
		}
		return "@" + m[1]
	})
	who := text(in.row, "author_id")
	if name := strings.Join(strings.Fields(p.f.about.People[who]), " "); !p.isMe(who) && name != "" {
		if said := "**" + markdownWords.Replace(name) + "** wrote:\n\n" + body; entities["note_comment"].field("body").holds(said) == nil {
			return said
		}
	}
	return body
}

// markdownWords has a name read as it is in Markdown.
var markdownWords = strings.NewReplacer(`\`, `\\`, `*`, `\*`, `_`, `\_`, "`", "\\`", `[`, `\[`, `]`, `\]`, `<`, `\<`, `&`, `\&`)

func (p *importPlan) folders(context.Context) error {
	e := entities["folder"]
	list := p.f.rows[e.name]
	of := map[string]*inRow{}
	rows := make([]*row, len(list))
	for i, in := range list {
		rows[i], of[in.id] = in.row, in
	}
	at := map[string]*row{}
	for _, r := range parentsFirst(rows) {
		in := of[r.id]
		values := p.values(in)
		if was := p.there[in.id]; was != nil {
			at[was.id] = was
			p.edit(e, in, was, values)
			continue
		}
		if above := at[text(&row{values: values}, "parent_id")]; above != nil {
			values["subnotebook_id"] = above.values["subnotebook_id"]
		} else {
			values["parent_id"], values["subnotebook_id"] = nil, p.filesIn(values)
		}
		p.ids[in.id] = p.fresh(in)
		at[p.ids[in.id]] = p.one(e, in, p.ids[in.id], values).r
	}
	for id, r := range at {
		p.placed[id] = r
	}
	return nil
}

// filesIn is whose files something goes in: its subnotebook's, or else the notebook's.
func (p *importPlan) filesIn(values map[string]any) any {
	if p.into.Subnotebook != "" {
		return p.into.Subnotebook
	}
	return values["subnotebook_id"]
}

func (p *importPlan) files(context.Context) error {
	file, version := entities["file"], entities["file_version"]
	versions := map[string][]*inRow{}
	for _, in := range p.f.rows[version.name] {
		size := int64(p.f.files[in.path].UncompressedSize64)
		if p.limits.File > 0 && size > p.limits.File {
			p.count("%d files are larger than this Preston takes, so they stay behind.")
			continue
		}
		versions[text(in.row, "file_id")] = append(versions[text(in.row, "file_id")], in)
	}
	for _, in := range p.f.rows[file.name] {
		list := versions[in.id]
		if len(list) == 0 {
			continue
		}
		values := p.values(in)
		was := p.there[in.id]
		next := int64(1)
		if was != nil {
			p.edit(file, in, was, values)
			d := p.s.st.DB()
			if err := p.q.QueryRowContext(context.Background(), rebind(d.Dialect, "SELECT COALESCE(MAX(number), 0) + 1 FROM file_versions WHERE file_id = ?"), was.id).Scan(&next); err != nil {
				return err
			}
		} else {
			if above := p.placed[text(&row{values: values}, "folder_id")]; above != nil {
				values["subnotebook_id"] = above.values["subnotebook_id"]
			} else {
				values["folder_id"], values["subnotebook_id"] = nil, p.filesIn(values)
			}
			p.ids[in.id] = p.fresh(in)
			p.one(file, in, p.ids[in.id], values)
		}
		if was != nil {
			// As for an upload: nobody adds a version while someone else has the file.
			if holder := text(was, "checked_out_by"); holder != "" && !p.v.is(holder) {
				if slices.ContainsFunc(list, func(ver *inRow) bool { return p.there[ver.id] == nil }) {
					p.count("%d files are checked out by someone else, so they get no new version.")
				}
				list = slices.DeleteFunc(list, func(ver *inRow) bool { return p.there[ver.id] == nil })
			}
		}
		slices.SortFunc(list, func(a, b *inRow) int {
			x, _ := a.row.values["number"].(int64)
			y, _ := b.row.values["number"].(int64)
			return int(max(-1, min(1, x-y)))
		})
		for _, ver := range list {
			if have := p.there[ver.id]; have != nil {
				p.same++
				continue
			}
			values := p.values(ver)
			values["file_id"] = p.ids[in.id]
			if n, _ := values["number"].(int64); was != nil || n < next {
				values["number"] = next
			}
			next = values["number"].(int64) + 1
			p.ids[ver.id] = p.fresh(ver)
			p.bytes += int64(p.f.files[ver.path].UncompressedSize64)
			p.one(version, ver, p.ids[ver.id], values)
		}
	}
	return nil
}

func (p *importPlan) noteFiles(context.Context) error {
	e := entities["note_file"]
	made := map[string]bool{}
	for _, in := range p.f.rows[e.name] {
		if p.there[in.id] != nil {
			p.same++
			continue
		}
		values := p.values(in)
		id := PairID(text(&row{values: values}, "note_id"), text(&row{values: values}, "file_id"))
		if id == "" || made[id] {
			continue
		}
		made[id], p.ids[in.id] = true, id
		p.one(e, in, id, values)
	}
	if p.into.Update {
		return p.taken(e.name)
	}
	return nil
}

func (p *importPlan) words(context.Context) error {
	e := entities["dictionary_word"]
	made := map[string]bool{}
	for _, in := range p.f.rows[e.name] {
		values := p.values(in)
		if in.row.values["subnotebook_id"] == nil && in.row.values["user_id"] == nil && !p.v.inNotebook() {
			continue // a word of the notebook's, which is not a guest's to add
		}
		id := workedIDOf(e, p.notebookID, values)
		if id == "" || made[id] {
			continue
		}
		made[id], p.ids[in.id] = true, id
		p.one(e, in, id, values)
	}
	return p.taken(e.name)
}

func (p *importPlan) searches(ctx context.Context) error {
	e := entities["saved_search"]
	list := p.f.rows[e.name]
	if len(list) == 0 {
		return nil
	}
	own, err := queryRows(ctx, p.q, p.s.st.DB().Dialect, e, " WHERE notebook_id = ? AND user_id = ? AND deleted_at IS NULL", p.notebookID, p.v.userID)
	if err != nil {
		return err
	}
	for _, in := range list {
		values := p.values(in)
		values["filters"] = p.filters(in)
		if was := p.there[in.id]; was != nil {
			p.edit(e, in, was, values)
			continue
		}
		if i := slices.IndexFunc(own, func(r *row) bool {
			return r.values["name"] == values["name"] && r.values["query"] == values["query"] && sameValue(r.values["filters"], values["filters"])
		}); i >= 0 {
			p.ids[in.id] = own[i].id
			p.same++
			continue
		}
		p.ids[in.id] = p.fresh(in)
		p.one(e, in, p.ids[in.id], values)
	}
	return nil
}

// filters are a saved search's, but for those that name what is not here.
func (p *importPlan) filters(in *inRow) jsonText {
	stored, _ := in.row.values["filters"].(jsonText)
	var list []map[string]any
	if json.Unmarshal([]byte(stored), &list) != nil {
		return "[]"
	}
	changed := false
	list = slices.DeleteFunc(list, func(f map[string]any) bool {
		id, _ := f["id"].(string)
		now := id
		switch {
		case id == "":
			return false
		case f["kind"] == "in":
			now = p.ids[id]
		case f["kind"] == "by" && p.isMe(id):
			now = p.v.userID
		case f["kind"] == "by" && !p.members[id]:
			now = ""
		}
		f["id"], changed = now, changed || now != id
		return now == ""
	})
	if !changed {
		return stored
	}
	raw, err := json.Marshal(list)
	if err != nil {
		return "[]"
	}
	return jsonText(raw)
}

func (p *importPlan) favorites(context.Context) error {
	e := entities["favorite"]
	made := map[string]bool{}
	for _, in := range p.f.rows[e.name] {
		if p.into.Subnotebook != "" && in.row.values["subnotebook_id"] != nil {
			continue
		}
		values := p.values(in)
		id := workedIDOf(e, p.notebookID, values)
		if id == "" || made[id] {
			continue
		}
		made[id], p.ids[in.id] = true, id
		p.one(e, in, id, values)
	}
	return p.taken(e.name)
}

func (p *importPlan) themes(ctx context.Context) error {
	e := entities["notebook_theme"]
	list := p.f.rows[e.name]
	if len(list) == 0 || p.into.Subnotebook != "" {
		return nil
	}
	if !authz.Can(p.v.role, authz.ManageMembers) {
		p.count("Themes stay behind: only owners and admins add them to a notebook.")
		return nil
	}
	own, err := listRows(ctx, p.q, p.s.st.DB().Dialect, e, p.notebookID)
	if err != nil {
		return err
	}
	suggested := slices.ContainsFunc(own, func(r *row) bool { return r.values["suggested_at"] != nil })
	n := len(own)
	for _, in := range list {
		values := p.values(in)
		if suggested {
			values["suggested_at"] = nil
		}
		if !p.isMe(p.f.about.By.ID) {
			values["source_id"] = nil // a theme of someone else's own
		}
		if was := p.there[in.id]; was != nil {
			p.edit(e, in, was, values)
			continue
		}
		if i := slices.IndexFunc(own, func(r *row) bool {
			return r.values["name"] == values["name"] && sameValue(r.values["body"], values["body"])
		}); i >= 0 {
			p.ids[in.id] = own[i].id
			p.same++
			continue
		}
		if n++; n > maxNotebookThemes {
			p.count("%d themes stay behind: a notebook has 10 at most.")
			continue
		}
		p.ids[in.id] = p.fresh(in)
		p.one(e, in, p.ids[in.id], values)
	}
	return nil
}

// textHere is a text of the export with the IDs that things have here.
func (p *importPlan) textHere(t *noteText) (*noteText, error) {
	out := &noteText{update: renameIDs(t.update, p.ids), md: renameText(t.md, p.ids)}
	// What was here before may have an ID of another shape, which takes a change of the
	// document.
	odd := func(address string, _ bool) string {
		if m := keptAddress.FindStringSubmatch(address); m != nil && p.ids[m[3]] != "" {
			return keptFile(p.notebookID, m[2], p.ids[m[3]])
		}
		return address
	}
	if !strings.Contains(out.md, "/api/v1/notebooks/") || len(out.update) == 0 {
		return out, nil
	}
	doc, err := ydoc.Read(out.update)
	if err != nil {
		return nil, err
	}
	doc, changed := ydoc.Readdress(doc, odd)
	if !changed {
		return out, nil
	}
	more, err := ydoc.Replace([][]byte{out.update}, doc, freshClient())
	if err != nil || more == nil {
		return out, err
	}
	out.update, err = ydoc.Merge(out.update, more)
	out.md = writeBody(doc)
	return out, err
}

// texts plans what becomes of the texts of notes that are here. Two that were written on
// from the same text are put together, and hold what was written in either. If they have
// nothing in common but what they are of, both stay, side by side.
func (p *importPlan) texts(ctx context.Context) error {
	d := p.s.st.DB()
	for _, in := range p.f.rows["note"] {
		was := p.there[in.id]
		if was == nil || in.text == nil {
			continue
		}
		t, err := p.textHere(in.text)
		if err != nil {
			return err
		}
		if t.md == text(was, "body") || len(t.update) == 0 {
			continue
		}
		rows, err := loadDoc(ctx, p.q, d.Dialect, was.id)
		if err != nil {
			return err
		}
		related, err := ydoc.Related(updatesOf(rows), [][]byte{t.update})
		if err != nil {
			return err
		}
		if related || len(rows) == 0 && text(was, "body") == "" {
			doc, err := ydoc.Read(append(updatesOf(rows), t.update)...)
			if err != nil {
				return err
			}
			if md := writeBody(doc); md != text(was, "body") && !bodyTooLong(md) {
				p.edits = append(p.edits, &planned{in: in, e: entities["note"], was: was, r: &row{id: was.id, values: map[string]any{"body": md}}, text: t})
			}
			continue
		}
		if err := p.beside(ctx, in, was, t); err != nil {
			return err
		}
	}
	return nil
}

// beside plans a note next to one that is here, with what the export has it say.
func (p *importPlan) beside(ctx context.Context, in *inRow, was *row, t *noteText) error {
	e := entities["note"]
	id := ""
	for n := 1; id == ""; n++ {
		r, err := loadRow(ctx, p.q, p.s.st.DB().Dialect, e, importedID(p.notebookID, "beside\n"+in.id, n))
		if err != nil {
			return err
		}
		if !r.exists {
			id = r.id
		} else if r.values["deleted_at"] == nil && text(r, "body") == t.md {
			return nil // from the last time
		}
	}
	values := p.values(in)
	for _, name := range []string{"subnotebook_id", "unfiled_by", "parent_id"} {
		values[name] = was.values[name]
	}
	for _, name := range []string{"day", "picture_id", "locked_by", "locked_at", "pinned_at"} {
		values[name] = nil
	}
	const of, most = " (imported)", 200
	title := []rune(notename.Shown(nameOf(map[string]any{"title": in.row.values["title"], "day": in.row.values["day"], "body": t.md}), ""))
	values["title"] = trimmed(string(title[:min(len(title), most-len(of))])) + of
	n := p.one(e, in, id, values)
	n.text = &noteText{update: t.update, md: t.md}
	p.placed[id] = n.r
	p.aside++
	return nil
}

// ImportLook is what an import is going to make, for whoever is about to.
type ImportLook struct {
	What string `json:"what"`
	Name string `json:"name"`
	// By and Made are who made the export, and when.
	By   string    `json:"by"`
	Made time.Time `json:"made"`
	// New counts what is made, by the kind of thing: the entities' names.
	New map[string]int `json:"new"`
	// Changed and Same are how many of the notes here change, and how many things here are
	// as they are in the export; Beside is how many notes come next to one here that says
	// something else.
	Changed int `json:"changed"`
	Same    int `json:"same"`
	Beside  int `json:"beside"`
	// Known says that some of it is here already, from an earlier import or because the
	// export is of this notebook.
	Known bool `json:"known"`
	// Tree is the notes and subnotebooks as they will be, at most maxLook of them.
	Tree []LookRow `json:"tree"`
	More int       `json:"more"`
	// Notices say what can't come along.
	Notices []string `json:"notices"`
	Bytes   int64    `json:"bytes"`
}

// LookRow is a subnotebook or a note in a look.
type LookRow struct {
	Kind  string `json:"kind"` // subnotebook, unfiled or note
	Name  string `json:"name"`
	Icon  string `json:"icon"`
	Color string `json:"color"`
	Depth int    `json:"depth"`
	// State is new, changed or same.
	State string `json:"state"`
}

const maxLook = 500

// LookAtImport says what an import would make, and makes nothing.
func (s *Service) LookAtImport(ctx context.Context, userID, notebookID string, f *ImportFile, into ImportInto) (*ImportLook, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	limits, err := s.FileLimits(ctx)
	if err != nil {
		return nil, err
	}
	p, err := s.planImport(ctx, s.st.DB(), v, notebookID, f, into, limits, s.now())
	if err != nil {
		return nil, err
	}
	look := p.look()
	if !into.Update {
		if err := p.match(ctx); err != nil {
			return nil, err
		}
		for _, in := range f.rows["note"] {
			look.Known = look.Known || p.there[in.id] != nil
		}
	}
	return look, nil
}

func (p *importPlan) look() *ImportLook {
	out := &ImportLook{What: p.f.about.What, Name: p.f.about.Name, By: p.f.about.By.Name, Made: p.f.about.Made, New: map[string]int{},
		Same: p.same, Beside: p.aside, Known: len(p.there) > 0, Tree: []LookRow{}, Notices: append([]string{}, p.f.said()...), Bytes: p.bytes}
	for _, what := range slices.Sorted(maps.Keys(p.counted)) {
		if strings.Contains(what, "%d") {
			what = fmt.Sprintf(what, p.counted[what])
		}
		out.Notices = append(out.Notices, what)
	}
	state := map[string]string{}
	under := map[string][]*row{}
	for _, n := range p.makes {
		out.New[n.e.name]++
		if n.e.name == "note" || n.e.name == "subnotebook" {
			state[n.r.id] = "new"
		}
	}
	changed := map[string]bool{}
	for _, n := range p.edits {
		at := n.r.id
		if n.e.parentEntity == "note" {
			at = text(n.was, "note_id")
		} else if n.e.name != "note" {
			continue
		}
		changed[at] = true
		state[at] = "changed"
	}
	for _, n := range p.makes {
		// Something new on a note that is here changes it.
		if n.e.parentEntity == "note" {
			if at := text(n.r, "note_id"); state[at] != "new" {
				changed[at], state[at] = true, "changed"
			}
		}
	}
	out.Changed = len(changed)
	name := func(r *row) string {
		values := maps.Clone(r.values)
		for _, n := range p.makes {
			if n.r == r && n.text != nil {
				values["body"] = n.text.md
			}
		}
		return notename.Shown(nameOf(values), "")
	}
	for _, r := range p.placed {
		if r.values["sort_key"] == nil || r.values["title"] == nil {
			continue // a folder
		}
		at := text(r, "parent_id")
		if at == "" || p.placed[at] == nil {
			at = "in " + text(r, "subnotebook_id")
		}
		under[at] = append(under[at], r)
	}
	total := 0
	add := func(r LookRow) {
		if total++; len(out.Tree) < maxLook {
			out.Tree = append(out.Tree, r)
		}
	}
	var walk func(at string, depth int)
	walk = func(at string, depth int) {
		list := under[at]
		delete(under, at)
		slices.SortFunc(list, inOrder)
		for _, r := range list {
			st := state[r.id]
			if st == "" {
				st = "same"
			}
			shown := ""
			if len(out.Tree) < maxLook {
				shown = name(r)
			}
			add(LookRow{Kind: "note", Name: shown, Icon: text(r, "icon"), Depth: depth, State: st})
			walk(r.id, depth+1)
		}
	}
	if p.into.Subnotebook == "" {
		subs := slices.Clone(p.f.rows["subnotebook"])
		slices.SortFunc(subs, func(a, b *inRow) int { return inOrder(a.row, b.row) })
		for _, in := range subs {
			st := "new"
			if p.there[in.id] != nil {
				st = "same"
			}
			add(LookRow{Kind: "subnotebook", Name: text(in.row, "name"), Icon: text(in.row, "icon"), Color: text(in.row, "color"), State: st})
			walk("in "+p.ids[in.id], 1)
		}
		if len(under["in "]) > 0 {
			add(LookRow{Kind: "unfiled", Name: "Unfiled", State: "same"})
			walk("in ", 1)
		}
	}
	for _, at := range slices.Sorted(maps.Keys(under)) {
		walk(at, 0)
	}
	out.More = total - len(out.Tree)
	return out
}

// Imported is what an import did, enough to take it back.
type Imported struct {
	Notebook string    `json:"notebook"`
	By       string    `json:"by"`
	At       time.Time `json:"at"`
	// Made are the rows it made that are not on a note it made, in the order to delete them.
	Made []importedRow `json:"made"`
	// Changed are the fields it changed, with what they were.
	Changed []importedEdit `json:"changed"`
	// Notes is how many notes it made or changed, and First one of them to show.
	Notes int    `json:"notes"`
	First string `json:"first"`
	// Here is how many of the export's rows there are in the notebook after it, by the kind of
	// thing, made now or there before; and under pastVersions how many earlier versions.
	Here map[string]int `json:"here"`
}

// pastVersions is what the earlier versions of notes are counted as, being no rows.
const pastVersions = "note_version"

// countHere looks in the database for all that the export has, after it was written.
func (p *importPlan) countHere(ctx context.Context, tx *sql.Tx) (map[string]int, error) {
	d := p.s.st.DB()
	out := map[string]int{}
	for _, name := range syncOrder {
		rows := p.f.rows[name]
		if name == updateRows || len(rows) == 0 {
			continue
		}
		var ids []string
		for _, in := range rows {
			if id := p.ids[in.id]; id != "" {
				ids = append(ids, id)
			}
		}
		here := map[string]bool{}
		if err := p.each(ids, func(marks string, args []any) error {
			found, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT id FROM "+entities[name].table+" WHERE id IN ("+marks+") AND deleted_at IS NULL"), args...)
			for _, id := range found {
				here[id] = true
			}
			return err
		}); err != nil {
			return nil, err
		}
		for _, in := range rows {
			if here[p.ids[in.id]] {
				out[name]++
			}
		}
	}
	for _, in := range p.f.rows["note"] {
		if in.history == "" || p.ids[in.id] == "" {
			continue
		}
		raw, err := p.f.read(in.history, maxOneHistory)
		if err != nil {
			return nil, err
		}
		var list []json.RawMessage
		if json.Unmarshal(raw, &list) != nil {
			continue
		}
		var n int
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT COUNT(*) FROM note_versions WHERE note_id = ?"), p.ids[in.id]).Scan(&n); err != nil {
			return nil, err
		}
		out[pastVersions] += min(n, len(list))
	}
	return out, nil
}

type importedRow struct {
	Entity string `json:"entity"`
	ID     string `json:"id"`
}

type importedEdit struct {
	importedRow
	Was map[string]json.RawMessage `json:"was"`
	Is  map[string]json.RawMessage `json:"is"`
}

type keptBytes struct {
	key  string
	size int64
}

// Import makes the import, all of it or nothing.
func (s *Service) Import(ctx context.Context, userID, notebookID string, f *ImportFile, into ImportInto, keep Keeper) (out *Imported, err error) {
	ctx = withoutRules(ctx) // they are for what someone does, and these notes are done
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	limits, err := s.FileLimits(ctx)
	if err != nil {
		return nil, err
	}
	kept := map[string]keptBytes{} // by the row's ID in the export
	defer func() {
		// The bytes of an import that was not made belong to nothing.
		if err != nil {
			for _, k := range kept {
				_ = keep.Remove(k.key)
			}
		}
	}()
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return nil, err
	}
	for range 3 {
		// The bytes are kept before anything is written, since that takes the longest.
		p, err := s.planImport(ctx, s.st.DB(), v, notebookID, f, into, limits, s.now())
		if err != nil {
			return nil, err
		}
		if err := p.keepBytes(ctx, keep, kept); err != nil {
			return nil, err
		}
		again := false
		err = s.inNotebook(ctx, notebookID, func(q store.Queries, tx *sql.Tx) error {
			again = false
			p, err := s.planImport(ctx, tx, v, notebookID, f, into, limits, s.now())
			if err != nil {
				return err
			}
			for _, n := range p.makes {
				if n.e.field("storage_key") != nil && kept[n.in.id].key == "" {
					again = true // something here changed meanwhile
					return nil
				}
			}
			out, err = p.write(ctx, q, tx, kept)
			return err
		})
		if err != nil {
			return nil, rejectionError(err)
		}
		if !again {
			return out, s.changed(ctx, notebookID, since)
		}
	}
	return nil, apperr.New(apperr.Conflict, "The notebook changed while this was imported. Try again.")
}

func (p *importPlan) keepBytes(ctx context.Context, keep Keeper, kept map[string]keptBytes) error {
	for _, n := range p.makes {
		if n.e.field("storage_key") == nil || kept[n.in.id].key != "" {
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		size := int64(p.f.files[n.in.path].UncompressedSize64)
		r, err := p.f.open(n.in.path, size)
		if err != nil {
			return err
		}
		key, got, _, err := keep.Save(r, size)
		_ = r.Close()
		if err != nil {
			return err
		}
		kept[n.in.id] = keptBytes{key, got}
	}
	return nil
}

// write writes what is planned, inside the caller's transaction.
func (p *importPlan) write(ctx context.Context, q store.Queries, tx *sql.Tx, kept map[string]keptBytes) (*Imported, error) {
	d := p.s.st.DB()
	out := &Imported{Notebook: p.notebookID, By: p.v.userID, At: p.now}
	if p.limits.Notebook > 0 {
		var more int64
		for _, n := range p.makes {
			if n.e.name == "file_version" {
				more += kept[n.in.id].size
			}
		}
		if more > 0 {
			if err := p.s.withinLimit(ctx, tx, p.notebookID, more, p.limits); err != nil {
				return nil, err
			}
		}
	}
	if err := p.sortIn(ctx, tx); err != nil {
		return nil, err
	}
	scopes := map[string]scope{} // of the notes and files that rows hang off
	in := func(e *entity, r *row) (scope, error) {
		if e.parent == "" {
			return ownScope(e, r), nil
		}
		at := text(r, e.parent)
		if _, ok := scopes[at]; !ok {
			got, err := scopeOf(ctx, tx, d.Dialect, e, r)
			if err != nil {
				return "", err
			}
			scopes[at] = got
		}
		return scopes[at], nil
	}
	made := map[string]bool{}
	add := func(e *entity, r *row, names []string, first, last time.Time) error {
		at, err := in(e, r)
		if err != nil {
			return err
		}
		if err := saveRow(ctx, tx, d.Dialect, e, r, names, last); err != nil {
			return fmt.Errorf("import a %s: %w", e.label(), err)
		}
		if !first.Equal(last) {
			if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "UPDATE "+e.table+" SET created_at = ? WHERE id = ?"), first, r.id); err != nil {
				return err
			}
		}
		if e.name == "note" || e.name == "file" {
			scopes[r.id] = at
		}
		made[r.id] = true
		if e.parent == "" || !made[text(r, e.parent)] {
			out.Made = append(out.Made, importedRow{e.name, r.id})
		}
		return logChange(ctx, q, p.v.userID, p.notebookID, e, r, names, at, p.now)
	}
	order := map[string]int{}
	for i, name := range syncOrder {
		order[name] = i
	}
	slices.SortStableFunc(p.makes, func(a, b *planned) int { return order[a.e.name] - order[b.e.name] })
	for _, n := range p.makes {
		if n.e.field("storage_key") != nil {
			n.r.values["storage_key"], n.r.values["size"] = kept[n.in.id].key, kept[n.in.id].size
		}
		if n.e.name != "note" {
			if err := add(n.e, n.r, n.fields, n.made, n.last); err != nil {
				return nil, err
			}
			continue
		}
		t := &noteText{}
		if n.text != nil {
			var err error
			if t, err = p.textHere(n.text); err != nil {
				return nil, err
			}
		}
		n.r.values["body"] = t.md
		if err := add(n.e, n.r, n.fields, n.made, n.last); err != nil {
			return nil, err
		}
		if out.Notes++; out.First == "" {
			out.First = n.r.id
		}
		if len(t.update) > 0 {
			doc := &row{id: uuid.Must(uuid.NewV7()).String(), notebookID: p.notebookID, clocks: map[string]string{}, values: map[string]any{
				"note_id": n.r.id, "data": base64.StdEncoding.EncodeToString(t.update), "deleted_at": nil}}
			names := []string{"note_id", "data", "deleted_at"}
			for _, name := range names {
				doc.clocks[name] = serverHLC(p.now)
			}
			if err := add(entities[updateRows], doc, names, p.now, p.now); err != nil {
				return nil, err
			}
		}
		if n.in.history != "" && n.text == n.in.text {
			if err := p.writeHistory(ctx, tx, n); err != nil {
				return nil, err
			}
		}
	}
	if err := p.writeEdits(ctx, q, tx, out); err != nil {
		return nil, err
	}
	var err error
	out.Here, err = p.countHere(ctx, tx)
	return out, err
}

// writeEdits changes what is here already. Each goes as an op of the server's in the
// importer's name, so that what follows from it does too: a new title in the links to it.
func (p *importPlan) writeEdits(ctx context.Context, q store.Queries, tx *sql.Tx, out *Imported) error {
	d := p.s.st.DB()
	notes := map[string]bool{}
	// Texts first: one that has a new name in a link already is not written again when the
	// note it leads to gets that name, which would leave it in there twice.
	slices.SortStableFunc(p.edits, func(a, b *planned) int {
		switch {
		case (a.text != nil) == (b.text != nil):
			return 0
		case a.text != nil:
			return -1
		}
		return 1
	})
	for _, n := range p.edits {
		at := n.r.id
		if n.e.parentEntity == "note" {
			at = text(n.was, "note_id")
		}
		if n.e.name == "note" || n.e.parentEntity == "note" {
			notes[at] = true
		}
		if n.text != nil {
			if err := roomFor(ctx, tx, d.Dialect, n.r.id, base64.StdEncoding.EncodeToString(n.text.update)); err != nil {
				return err
			}
			if err := p.s.derivedOp(ctx, q, tx, p.v, p.notebookID, updateRows, uuid.Must(uuid.NewV7()).String(), serverHLC(p.now), map[string]any{
				"note_id": n.r.id, "data": base64.StdEncoding.EncodeToString(n.text.update), "deleted_at": nil}, p.now); err != nil {
				return err
			}
			if err := p.s.renderDoc(ctx, q, tx, p.v, p.notebookID, n.r.id, "", p.now); err != nil {
				return err
			}
			was, _ := json.Marshal(text(n.was, "body"))
			is, _ := json.Marshal(text(n.r, "body"))
			out.Changed = append(out.Changed, importedEdit{importedRow{"note", n.r.id}, map[string]json.RawMessage{"body": was}, map[string]json.RawMessage{"body": is}})
			continue
		}
		e := importedEdit{importedRow{n.e.name, n.r.id}, map[string]json.RawMessage{}, map[string]json.RawMessage{}}
		fields := map[string]any{}
		for _, name := range n.fields {
			fields[name] = jsonValue(n.r.values[name])
			was, err := json.Marshal(jsonValue(n.was.values[name]))
			if err != nil {
				return err
			}
			is, err := json.Marshal(fields[name])
			if err != nil {
				return err
			}
			e.Was[name], e.Is[name] = was, is
		}
		hlc := stampAfter(p.now, n.was.clocks, n.fields)
		if err := p.s.derivedOp(ctx, q, tx, p.v, p.notebookID, n.e.name, n.r.id, hlc, fields, p.now); err != nil {
			return fmt.Errorf("change a %s: %w", n.e.label(), err)
		}
		out.Changed = append(out.Changed, e)
	}
	out.Notes += len(notes)
	for id := range notes {
		if out.First == "" {
			out.First = id
		}
	}
	return nil
}

// sortIn puts what comes to a list that has things in it after them, in its own order.
func (p *importPlan) sortIn(ctx context.Context, tx *sql.Tx) error {
	d := p.s.st.DB()
	made := map[string]bool{}
	for _, n := range p.makes {
		made[n.r.id] = true
	}
	type list struct {
		e     *entity
		where string
		args  []any
		rows  []*row
	}
	lists := map[string]*list{}
	var order []string
	for _, n := range p.makes {
		if n.e.field("sort_key") == nil {
			continue
		}
		in, l := "", &list{e: n.e}
		parent, sub, note, drawing := text(n.r, "parent_id"), text(n.r, "subnotebook_id"), text(n.r, "note_id"), text(n.r, "drawing_id")
		switch {
		case n.e.name == "note" && parent != "":
			in, l.where, l.args = parent, "parent_id = ?", []any{parent}
		case n.e.name == "note" && sub != "":
			in, l.where, l.args = sub, "subnotebook_id = ? AND parent_id IS NULL", []any{sub}
		case n.e.name == "note":
			l.where, l.args = "unfiled_by = ? AND parent_id IS NULL", []any{p.v.userID}
		case n.e.name == "drawing_shape":
			in, l.where, l.args = drawing, "drawing_id = ?", []any{drawing}
		case n.e.name == "note_field":
			in, l.where, l.args = note, "note_id = ?", []any{note}
		}
		if made[in] {
			continue // all that is in it comes with it
		}
		key := n.e.name + "\n" + in
		if lists[key] == nil {
			lists[key] = l
			order = append(order, key)
		}
		lists[key].rows = append(lists[key].rows, n.r)
	}
	for _, key := range order {
		l := lists[key]
		last, err := lastKey(ctx, tx, d.Dialect, p.v, l.e, p.notebookID, l.where, l.args...)
		if err != nil {
			return err
		}
		if last == "" {
			continue
		}
		slices.SortStableFunc(l.rows, inOrder)
		for _, r := range l.rows {
			if last, err = keyAfter(last); err != nil {
				return err
			}
			r.values["sort_key"] = last
		}
	}
	return nil
}

// writeHistory gives a note the earlier versions that the export has of it. Of the people
// who wrote them only the importer is known here.
func (p *importPlan) writeHistory(ctx context.Context, tx *sql.Tx, n *planned) error {
	raw, err := p.f.read(n.in.history, maxOneHistory)
	if err != nil || raw == nil {
		return err
	}
	var list []exchangeVersionRow
	if json.Unmarshal(raw, &list) != nil {
		return notAnExport("%s is damaged.", n.in.history)
	}
	if len(list) > maxVersions+2*maxEvents {
		older := list[:len(list)-maxVersions-2*maxEvents]
		list = list[len(older):]
		older = slices.DeleteFunc(slices.Clone(older), func(v exchangeVersionRow) bool { return v.Name == "" })
		list = append(older[max(0, len(older)-maxNamed):], list...)
	}
	named := 0
	d := p.s.st.DB()
	for _, v := range list {
		var tags tagsChanged
		switch v.Event {
		case "", eventLocked, eventUnlocked:
		case eventTagged:
			if json.Unmarshal([]byte(v.Body), &tags) != nil {
				continue
			}
		default:
			continue
		}
		if !p.isPast(v.At) || bodyTooLong(v.Body) || strings.ContainsRune(v.Body, 0) {
			continue
		}
		if nameShape(v.Name, maxVersionName) != nil || v.Event != "" || named >= maxNamed {
			v.Name = ""
		} else if v.Name != "" {
			named++
		}
		if !p.isPast(v.Began) || v.Began.After(v.At) {
			v.Began = v.At
		}
		who := ""
		if p.isMe(v.By) {
			who = p.v.userID
		}
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "INSERT INTO note_versions (id, notebook_id, note_id, actor_id, body, event, name, created_at, updated_at)"+
			" VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"), uuid.Must(uuid.NewV7()).String(), p.notebookID, n.r.id, nilIfEmpty(who), renameText(v.Body, p.ids), v.Event, v.Name,
			v.Began.UTC(), v.At.UTC()); err != nil {
			return err
		}
	}
	return nil
}

// UndoImport takes an import back: what it made goes in the trash, and what it changed is
// as it was, but for what was changed again since.
func (s *Service) UndoImport(ctx context.Context, userID string, did *Imported) error {
	ctx = withoutRules(ctx)
	if did.By != userID {
		return apperr.New(apperr.NotFound, "No such import.")
	}
	v, err := s.viewer(ctx, s.st, userID, did.Notebook)
	if err != nil {
		return err
	}
	since, err := s.st.GetChangeSeq(ctx, did.Notebook)
	if err != nil {
		return err
	}
	d := s.st.DB()
	err = s.inNotebook(ctx, did.Notebook, func(q store.Queries, tx *sql.Tx) error {
		now := s.now()
		made := map[string]bool{}
		for _, m := range did.Made {
			made[m.ID] = true
		}
		gone := map[string]bool{} // subnotebooks that go, with all in them
		for _, m := range did.Made {
			e := entities[m.Entity]
			if e == nil || m.Entity == updateRows {
				continue
			}
			r, err := loadRow(ctx, tx, d.Dialect, e, m.ID)
			if err != nil {
				return err
			}
			if !r.exists || r.notebookID != did.Notebook || r.values["deleted_at"] != nil || gone[text(r, "subnotebook_id")] {
				continue
			}
			if m.Entity == "subnotebook" {
				others, err := s.othersIn(ctx, tx, r.id, made)
				if err != nil {
					return err
				}
				if others {
					continue // someone put something of theirs in it
				}
				gone[r.id] = true
			}
			in, err := scopeOf(ctx, tx, d.Dialect, e, r)
			if err != nil {
				return err
			}
			if !v.sees(in) {
				continue
			}
			// They may have fewer rights than when they imported it.
			if err := v.mayWriteIn(e, in, e.needs(), nil); err != nil {
				return err
			}
			if held, err := s.isHeld(ctx, tx, v, e, r); err != nil {
				return err
			} else if held {
				continue // a locked note stays, and a file that someone else has checked out
			}
			if err := s.follow(ctx, q, tx, userID, did.Notebook, e, r.id, serverHLC(now), map[string]any{"deleted_at": now}, in, now); err != nil {
				return err
			}
		}
		for _, c := range slices.Backward(did.Changed) {
			e := entities[c.Entity]
			if e == nil {
				continue
			}
			r, err := loadRow(ctx, tx, d.Dialect, e, c.ID)
			if err != nil {
				return err
			}
			if !r.exists || r.notebookID != did.Notebook {
				continue
			}
			fields := map[string]any{}
			var names []string
			for name, was := range c.Was {
				f := e.field(name)
				if f == nil {
					continue
				}
				is, err := decode(f, c.Is[name])
				if err == nil && sameValue(r.values[name], is) {
					fields[name] = was
					names = append(names, name)
				}
			}
			if len(names) == 0 {
				continue
			}
			if err := s.derivedOp(ctx, q, tx, v, did.Notebook, e.name, r.id, stampAfter(now, r.clocks, names), fields, now); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return rejectionError(err)
	}
	return s.changed(ctx, did.Notebook, since)
}

// isHeld says whether a lock or someone else's check-out keeps a row out of the trash.
func (s *Service) isHeld(ctx context.Context, q querier, v *viewer, e *entity, r *row) (bool, error) {
	dialect := s.st.DB().Dialect
	switch {
	case e.name == "note" && r.values["locked_by"] != nil && !v.is(text(r, "locked_by")):
		return true, nil // a lock that came with the import is their own
	case e.name == "note":
		_, found, err := lockedUnder(ctx, q, dialect, r.id, v.userID)
		return found, err
	case e.parentEntity == "note":
		note, err := loadRow(ctx, q, dialect, entities["note"], text(r, "note_id"))
		return err == nil && note.values["locked_by"] != nil && !v.is(text(note, "locked_by")), err
	case e.name == "file":
		holder := text(r, "checked_out_by")
		return holder != "" && !v.is(holder), nil
	case e.name == "file_version":
		_, holder, _, _, err := fileHolder(ctx, q, dialect, text(r, "file_id"))
		return holder != "" && !v.is(holder), err
	case e.name == "folder":
		_, _, _, found, err := checkedOutUnder(ctx, q, dialect, r.id, v.actor)
		return found, err
	}
	return false, nil
}

// othersIn says whether a subnotebook holds something live that is not among some rows.
func (s *Service) othersIn(ctx context.Context, tx *sql.Tx, subnotebook string, made map[string]bool) (bool, error) {
	for _, table := range []string{"notes", "folders", "files"} {
		ids, err := queryIDs(ctx, tx, rebind(s.st.DB().Dialect, "SELECT id FROM "+table+" WHERE subnotebook_id = ? AND deleted_at IS NULL"), subnotebook)
		if err != nil {
			return false, err
		}
		if slices.ContainsFunc(ids, func(id string) bool { return !made[id] }) {
			return true, nil
		}
	}
	return false, nil
}

// CanImport refuses someone who can't add anything to a notebook, before their file is
// taken.
func (s *Service) CanImport(ctx context.Context, userID, notebookID string) error {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return err
	}
	if v.inNotebook() {
		return nil
	}
	subnotebooks, err := queryIDs(ctx, s.st.DB(), rebind(s.st.DB().Dialect, "SELECT id FROM subnotebooks WHERE notebook_id = ? AND deleted_at IS NULL"), notebookID)
	if err != nil {
		return err
	}
	if slices.ContainsFunc(subnotebooks, func(id string) bool { return v.level(id) >= authz.All }) {
		return nil
	}
	return apperr.New(apperr.Forbidden, "Your role in this notebook does not allow adding to it.")
}
