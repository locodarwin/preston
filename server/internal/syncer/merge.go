package syncer

// Merging notes into one, and splitting one at its headings. Both work on the live
// documents and not on their Markdown, so what stays in a note stays as it is there, with
// the comments pinned to it. Pictures, drawings, files and comments go along as rows of
// the note they come to. The notes merged go to the trash whole, and the text of one that
// was split is in its history, so either can be put right by hand.

import (
	"context"
	"database/sql"
	"encoding/base64"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/notename"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

const (
	// maxMerged is the most notes that go into another at once.
	maxMerged = 50
	// maxParts is the most notes that one is split into.
	maxParts = 100
	// maxTitle is the most characters of a note's title.
	maxTitle = 200
)

// docOf reads a note's live document, and the updates that it is made of.
func (s *Service) docOf(ctx context.Context, tx *sql.Tx, r *row) (*ydoc.Node, [][]byte, error) {
	rows, err := loadDoc(ctx, tx, s.st.DB().Dialect, r.id)
	if err != nil {
		return nil, nil, err
	}
	if len(rows) == 0 {
		body, _ := r.values["body"].(string)
		return ydoc.Parse(body), nil, nil
	}
	doc, err := ydoc.Read(updatesOf(rows)...)
	return doc, updatesOf(rows), err
}

// writeDoc makes a document say next, changing only the blocks that differ.
func (s *Service) writeDoc(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, notebookID, id string, was [][]byte, next *ydoc.Node, now time.Time) error {
	if bodyTooLong(writeBody(next)) {
		return refuse(apperr.Invalid, "", "That would be too long for one note.")
	}
	update, err := ydoc.Replace(was, next, freshClient())
	if err != nil || update == nil {
		return err
	}
	data := base64.StdEncoding.EncodeToString(update)
	if err := roomFor(ctx, tx, s.st.DB().Dialect, id, data); err != nil {
		return err
	}
	if err := s.derivedOp(ctx, q, tx, v, notebookID, updateRows, uuid.Must(uuid.NewV7()).String(), serverHLC(now), map[string]any{
		"note_id": id, "data": data, "deleted_at": nil,
	}, now); err != nil {
		return err
	}
	return s.renderDoc(ctx, q, tx, v, notebookID, id, "", now)
}

// renamedIn is a block that names the copies of what it named: in its addresses and IDs,
// and never in its words.
func (c *copying) renamedIn(n *ydoc.Node) *ydoc.Node {
	attrs := func(a map[string]any) {
		for k, val := range a {
			if text, ok := val.(string); ok {
				if a[k] = c.renamedID(text); a[k] == val {
					a[k] = c.renamed(text)
				}
			}
		}
	}
	out := n.Clone()
	var walk func(n *ydoc.Node)
	walk = func(n *ydoc.Node) {
		attrs(n.Attrs)
		for _, m := range n.Marks {
			attrs(m.Attrs)
		}
		for _, k := range n.Content {
			walk(k)
		}
	}
	walk(out)
	return out
}

// attrsText is every address and ID that some blocks hold, to look for one in.
func attrsText(blocks []*ydoc.Node) string {
	var b strings.Builder
	var walk func(n *ydoc.Node)
	put := func(a map[string]any) {
		for _, val := range a {
			if text, ok := val.(string); ok {
				b.WriteString(text + "\n")
			}
		}
	}
	walk = func(n *ydoc.Node) {
		put(n.Attrs)
		for _, m := range n.Marks {
			put(m.Attrs)
		}
		for _, k := range n.Content {
			walk(k)
		}
	}
	for _, n := range blocks {
		walk(n)
	}
	return b.String()
}

// wordsOf are the characters of some blocks without any space, as a comment's quote is
// looked for: where a line ends differs between the two.
func wordsOf(blocks []*ydoc.Node) string {
	var b strings.Builder
	var walk func(n *ydoc.Node)
	walk = func(n *ydoc.Node) {
		b.WriteString(n.Text)
		for _, k := range n.Content {
			walk(k)
		}
	}
	for _, n := range blocks {
		walk(n)
	}
	return noSpaces(b.String())
}

func noSpaces(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, s)
}

func paragraph(text string) *ydoc.Node {
	p := &ydoc.Node{Type: "paragraph"}
	if text != "" {
		p.Content = []*ydoc.Node{{Type: "text", Text: text}}
	}
	return p
}

// withoutStyle is what a document has besides its own font and size.
func withoutStyle(blocks []*ydoc.Node) []*ydoc.Node {
	return slices.DeleteFunc(slices.Clone(blocks), func(n *ydoc.Node) bool { return n.Type == "noteStyle" })
}

// liveOn are the live rows of an entity on a note.
func (c *copying) liveOn(ctx context.Context, name, noteID, order string) ([]*row, error) {
	return queryRows(ctx, c.tx, c.s.st.DB().Dialect, entities[name], " WHERE note_id = ? AND deleted_at IS NULL ORDER BY "+order, noteID)
}

// MergeNotes puts the text of some notes at the end of another, in the order given, with
// what is on them, and moves them to the trash. All are in one place. Links to them lead
// to that note from then on, and the notes under them are under it.
func (s *Service) MergeNotes(ctx context.Context, userID, notebookID, intoID string, others []string) error {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return err
	}
	switch {
	case len(others) == 0:
		return apperr.New(apperr.Invalid, "Say which notes to merge.")
	case len(others) > maxMerged:
		return apperr.New(apperr.Invalid, "That is too many notes to merge at once. Merge them in parts.")
	}
	d := s.st.DB()
	e := entities["note"]
	return s.applyTogether(ctx, v, notebookID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		now := s.now()
		into, err := s.noteToWorkOn(ctx, tx, v, notebookID, intoID)
		if err != nil {
			return err
		}
		merged := map[string]*row{}
		var from []*row
		for _, id := range others {
			r, err := s.noteToWorkOn(ctx, tx, v, notebookID, id)
			if err != nil {
				return err
			}
			if id == intoID || merged[id] != nil {
				return refuse(apperr.Invalid, "", "Each note can be merged once.")
			}
			if ownScope(e, r) != ownScope(e, into) {
				return refuse(apperr.Invalid, "", "Only notes of one subnotebook can be merged.")
			}
			merged[id], from = r, append(from, r)
		}
		for _, r := range append([]*row{into}, from...) {
			if r.values["locked_by"] != nil {
				return refuse(apperr.Conflict, "", "%q is locked. Unlock it to merge it.", nameOf(r.values))
			}
		}
		if err := s.outOfMerged(ctx, tx, into, merged, add); err != nil {
			return err
		}

		c := &copying{s: s, q: q, tx: tx, actor: userID, notebookID: notebookID, now: now}
		for _, r := range from {
			c.name(r.id, into.id)
		}
		doc, was, err := s.docOf(ctx, tx, into)
		if err != nil {
			return err
		}
		next := &ydoc.Node{Type: "doc"}
		for _, n := range doc.Content {
			next.Content = append(next.Content, c.renamedIn(n))
		}
		if len(withoutStyle(next.Content)) == 1 {
			// An empty note is one empty paragraph.
			if at := len(next.Content) - 1; next.Content[at].Type == "paragraph" && len(next.Content[at].Content) == 0 {
				next.Content = next.Content[:at]
			}
		}
		set := map[string]any{}
		tags, names := tagsOf(into.values["tags"]), stringsOf(into.values["aliases"])
		for _, r := range from {
			theirs, _, err := s.docOf(ctx, tx, r)
			if err != nil {
				return err
			}
			if err := c.rows(ctx, r.id, into, []string{"note_attachment", "note_drawing", "drawing_shape", "note_thread", "note_comment"}, nil); err != nil {
				return err
			}
			files, err := c.liveOn(ctx, "note_file", r.id, "id")
			if err != nil {
				return err
			}
			for _, f := range files {
				fileID, _ := f.values["file_id"].(string)
				if err := add(s.serverOp("note_file", PairID(into.id, fileID), map[string]any{
					"note_id": into.id, "file_id": fileID, "added_by": userID, "deleted_at": nil})); err != nil {
					return err
				}
			}
			said, err := c.fieldsInto(ctx, r, into, add)
			if err != nil {
				return err
			}
			title, _ := r.values["title"].(string)
			if day, _ := r.values["day"].(string); title == "" && day != "" {
				title = nameOf(r.values)
			}
			if title != "" {
				next.Content = append(next.Content, &ydoc.Node{Type: "heading", Attrs: map[string]any{"level": int64(1)}, Content: paragraph(title).Content})
			} else if len(next.Content) > 0 {
				next.Content = append(next.Content, &ydoc.Node{Type: "horizontalRule"})
			}
			next.Content = append(next.Content, said...)
			for _, n := range withoutStyle(theirs.Content) {
				next.Content = append(next.Content, c.renamedIn(n))
			}
			for _, tag := range tagsOf(r.values["tags"]) {
				if !slices.ContainsFunc(tags, func(t string) bool { return sameCase(t) == sameCase(tag) }) {
					tags = append(tags, tag)
				}
			}
			for _, name := range append([]string{title}, stringsOf(r.values["aliases"])...) {
				if name != "" && len(names) < maxAliases && !strings.EqualFold(name, nameOf(into.values)) &&
					!slices.ContainsFunc(names, func(n string) bool { return strings.EqualFold(n, name) }) {
					names = append(names, name)
				}
			}
			if picture, _ := r.values["picture_id"].(string); picture != "" && into.values["picture_id"] == nil && set["picture_id"] == nil {
				if own := c.renamedID(picture); own != picture {
					set["picture_id"] = own
				}
			}
		}
		if err := s.writeDoc(ctx, q, tx, v, notebookID, into.id, was, next, now); err != nil {
			return err
		}
		if len(tags) > len(tagsOf(into.values["tags"])) {
			set["tags"] = tags
		}
		if len(names) > len(stringsOf(into.values["aliases"])) {
			set["aliases"] = names
		}
		if len(set) > 0 {
			if err := add(s.serverOp("note", into.id, set)); err != nil {
				return err
			}
		}

		// Those under them come under this one, after what is there.
		last, err := s.lastUnder(ctx, tx, into.id)
		if err != nil {
			return err
		}
		for _, r := range from {
			below, err := queryRows(ctx, tx, d.Dialect, e, " WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort_key, id", r.id)
			if err != nil {
				return err
			}
			for _, b := range below {
				if merged[b.id] != nil || b.id == into.id {
					continue
				}
				if last, err = keyAfter(last); err != nil {
					return err
				}
				if err := add(s.serverOp("note", b.id, map[string]any{"parent_id": into.id, "sort_key": last})); err != nil {
					return err
				}
			}
		}
		for _, r := range from {
			if err := s.leadTo(ctx, q, tx, v, notebookID, r.id, into.id, merged, now); err != nil {
				return err
			}
		}
		for _, r := range slices.Backward(from) {
			if err := add(s.serverOp("note", r.id, map[string]any{"deleted_at": now})); err != nil {
				return err
			}
		}
		return nil
	})
}

// outOfMerged moves the note that others are merged into to where the topmost of those
// above it is, when it is under one of them: they are about to go.
func (s *Service) outOfMerged(ctx context.Context, tx *sql.Tx, into *row, merged map[string]*row, add func(Op) error) error {
	var top *row
	at := into
	for deep := 0; deep < maxTogether; deep++ {
		parent, _ := at.values["parent_id"].(string)
		if parent == "" {
			break
		}
		r, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["note"], parent)
		if err != nil {
			return err
		}
		if !r.exists {
			break
		}
		if at = r; merged[r.id] != nil {
			top = r
		}
	}
	if top == nil {
		return nil
	}
	return add(s.serverOp("note", into.id, map[string]any{"parent_id": top.values["parent_id"], "sort_key": top.values["sort_key"]}))
}

// lastUnder is the key of the last note under one, or "".
func (s *Service) lastUnder(ctx context.Context, tx *sql.Tx, id string) (string, error) {
	var last string
	err := tx.QueryRowContext(ctx, rebind(s.st.DB().Dialect, "SELECT COALESCE(MAX(sort_key), '') FROM notes WHERE parent_id = ? AND deleted_at IS NULL"), id).Scan(&last)
	return last, err
}

// stringsOf is a list of names as strings.
func stringsOf(val any) []string {
	var out []string
	for _, item := range listOf(val) {
		if text, ok := item.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

// fieldsInto gives a note the fields of one merged into it. One that it has itself with
// something else in it keeps that, and what the other said is given back, to stand in the
// text.
func (c *copying) fieldsInto(ctx context.Context, from, into *row, add func(Op) error) ([]*ydoc.Node, error) {
	list, err := c.liveOn(ctx, "note_field", from.id, "sort_key, id")
	if err != nil {
		return nil, err
	}
	has, err := c.liveOn(ctx, "note_field", into.id, "sort_key, id")
	if err != nil {
		return nil, err
	}
	last := ""
	if len(has) > 0 {
		last, _ = has[len(has)-1].values["sort_key"].(string)
	}
	var said []*ydoc.Node
	for _, f := range list {
		value, _ := f.values["value"].(string)
		if value == "" {
			continue
		}
		value, _ = renamedValue(entities["note_field"], entities["note_field"].field("value"), f, c.ids).(string)
		i := slices.IndexFunc(has, func(h *row) bool {
			if f.values["field_id"] != nil && h.values["field_id"] == f.values["field_id"] {
				return true
			}
			return h.values["name"] == f.values["name"] && h.values["kind"] == f.values["kind"]
		})
		if i >= 0 {
			h := has[i]
			switch h.values["value"] {
			case value:
			case "":
				if err := add(c.s.serverOp("note_field", h.id, map[string]any{"value": value})); err != nil {
					return nil, err
				}
				h.values["value"] = value
			default:
				name, _ := f.values["name"].(string)
				switch f.values["kind"] {
				case "picture":
					said = append(said, ydoc.Parse("![]("+pictureAt(c.notebookID, value)+")").Content...)
					continue
				case "link":
					said = append(said, &ydoc.Node{Type: "paragraph", Content: []*ydoc.Node{{Type: "text", Text: name,
						Marks: ydoc.Parse("[x](/notes?note=" + value + ")").Content[0].Content[0].Marks}}})
					continue
				}
				for n, line := range strings.Split(value, "\n") {
					if n == 0 {
						line = name + ": " + line
					}
					said = append(said, paragraph(line))
				}
			}
			continue
		}
		if last, err = keyAfter(last); err != nil {
			return nil, err
		}
		fields := map[string]any{"note_id": into.id, "field_id": nil, "name": f.values["name"], "kind": f.values["kind"], "value": value, "sort_key": last, "deleted_at": nil}
		id := uuid.NewString()
		if fieldID, _ := f.values["field_id"].(string); fieldID != "" && from.values["template_id"] == into.values["template_id"] {
			fields["field_id"], id = fieldID, NoteFieldID(into.id, fieldID)
		}
		if err := add(c.s.serverOp("note_field", id, fields)); err != nil {
			return nil, err
		}
		has = append(has, &row{id: id, values: fields})
	}
	return said, nil
}

// pictureAt is the address of a note's file, as a text shows it.
func pictureAt(notebookID, id string) string {
	return "/api/v1/notebooks/" + notebookID + "/attachments/" + id + "/file"
}

// leadTo makes the links to one note lead to another in the same place: in texts, in
// fields and in comments, whoever wrote them, but for those of some notes. Their words stay.
func (s *Service) leadTo(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, notebookID, was, is string, but map[string]*row, now time.Time) error {
	d := s.st.DB()
	c := &copying{ids: map[string]string{was: is}}
	ids, err := queryIDs(ctx, tx, rebind(d.Dialect, "SELECT note_id FROM note_links WHERE notebook_id = ? AND target_id = ? AND note_id <> ? ORDER BY note_id"), notebookID, was, was)
	if err != nil {
		return err
	}
	sv := serverViewer(v.userID)
	for _, id := range ids {
		if but[id] != nil {
			continue
		}
		r, err := loadRow(ctx, tx, d.Dialect, entities["note"], id)
		if err != nil {
			return err
		}
		if !r.exists || r.values["deleted_at"] != nil {
			continue
		}
		doc, updates, err := s.docOf(ctx, tx, r)
		if err != nil {
			return err
		}
		if err := s.writeDoc(ctx, q, tx, sv, notebookID, id, updates, c.renamedIn(doc), now); err != nil {
			return err
		}
	}
	// A field that is a link holds the ID alone, whatever it is. A text has it in an address,
	// where only a UUID names a note (LinkTarget): any other is somebody's words.
	inText := isPlainID(was) && isPlainID(is)
	for _, at := range []struct{ entity, field string }{{"note_field", "value"}, {"note_comment", "body"}} {
		var where []string
		args := []any{notebookID, was}
		if at.entity == "note_field" {
			where, args = append(where, "(kind = 'link' AND value = ?)"), append(args, was)
		}
		if inText {
			where, args = append(where, at.field+" LIKE ?"), append(args, "%note="+was+"%")
		}
		if len(where) == 0 {
			continue
		}
		e := entities[at.entity]
		list, err := queryRows(ctx, tx, d.Dialect, e, " WHERE notebook_id = ? AND note_id <> ? AND deleted_at IS NULL AND ("+strings.Join(where, " OR ")+") ORDER BY id", args...)
		if err != nil {
			return err
		}
		if len(list) == 0 {
			continue
		}
		in, err := scopesOf(ctx, tx, d.Dialect, e, list)
		if err != nil {
			return err
		}
		for _, r := range list {
			if on, _ := r.values["note_id"].(string); but[on] != nil {
				continue
			}
			text := renamedValue(e, e.field(at.field), r, c.ids)
			if err := s.followKeepingTime(ctx, q, tx, v.userID, notebookID, e, r.id, serverHLC(now), map[string]any{at.field: text}, in[r.id], now); err != nil {
				return err
			}
		}
	}
	return nil
}

// partOf is a piece of a note: a heading, and what comes after it up to the next one.
type partOf struct {
	title  string
	blocks []*ydoc.Node
}

// levelOf is a heading's level, and 0 for any other block.
func levelOf(n *ydoc.Node) int {
	if n.Type != "heading" {
		return 0
	}
	l, _ := n.Attr("level").(int64)
	return int(l)
}

// splitAt cuts blocks at their highest headings. One alone at the very top is the title
// of it all, and the ones below it count.
func splitAt(blocks []*ydoc.Node) (before []*ydoc.Node, parts []partOf) {
	blocks = withoutStyle(blocks)
	level := 0
	for l := 1; l <= 6 && level == 0; l++ {
		var at []int
		below := false
		for i, n := range blocks {
			switch got := levelOf(n); {
			case got == l:
				at = append(at, i)
			case got > l:
				below = true
			}
		}
		if len(at) > 1 || len(at) == 1 && (at[0] > 0 || !below) {
			level = l
		}
	}
	if level == 0 {
		return blocks, nil
	}
	for _, n := range blocks {
		if l := levelOf(n); l == level {
			title, whole := titleOf(n)
			p := partOf{title: title}
			if !whole {
				p.blocks = append(p.blocks, n)
			}
			parts = append(parts, p)
		} else if len(parts) == 0 {
			before = append(before, n)
		} else {
			p := &parts[len(parts)-1]
			p.blocks = append(p.blocks, n)
		}
	}
	return before, parts
}

// titleOf is a heading as a note's title, and whether that is all it says: not when it is
// too long for one, or holds a link or a picture.
func titleOf(heading *ydoc.Node) (string, bool) {
	var b strings.Builder
	whole := true
	for _, n := range heading.Content {
		if !n.IsText() {
			b.WriteString(" ")
			whole = false
			continue
		}
		b.WriteString(n.Text)
		if linkOf(n) {
			whole = false
		}
	}
	title := []rune(strings.Join(strings.Fields(b.String()), " "))
	if len(title) > maxTitle {
		title, whole = []rune(strings.TrimSpace(string(title[:maxTitle]))), false
	}
	return string(title), whole
}

func linkOf(n *ydoc.Node) bool {
	return slices.ContainsFunc(n.Marks, func(m ydoc.Mark) bool { return m.Type == "link" })
}

// SplitNote makes a note of each part of a note's text that its highest headings begin,
// under it and in their order. What came before the first heading stays, with its tags and
// fields. The pictures and drawings in a part are copied to it, and the comments on its
// words go along. It returns the IDs of the new notes.
func (s *Service) SplitNote(ctx context.Context, userID, notebookID, noteID string) ([]string, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["note"]
	var made []string
	err = s.applyTogether(ctx, v, notebookID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		made = nil
		now := s.now()
		note, err := s.noteToWorkOn(ctx, tx, v, notebookID, noteID)
		if err != nil {
			return err
		}
		if note.values["locked_by"] != nil {
			return lockRefusal("", "%s", LockedMessage)
		}
		doc, was, err := s.docOf(ctx, tx, note)
		if err != nil {
			return err
		}
		before, parts := splitAt(doc.Content)
		switch {
		case len(parts) == 0:
			return refuse(apperr.Invalid, "", "There is no heading in this note to split it at.")
		case len(parts) > maxParts:
			return refuse(apperr.Invalid, "", "This note has %d parts, and can be split into %d at most.", len(parts), maxParts)
		}
		var style []*ydoc.Node
		for _, n := range doc.Content {
			if n.Type == "noteStyle" {
				style = append(style, n)
			}
		}
		c := &copying{s: s, q: q, tx: tx, actor: userID, notebookID: notebookID, now: now}
		threads, err := c.liveOn(ctx, "note_thread", noteID, "id")
		if err != nil {
			return err
		}
		goes := threadsIn(threads, before, parts)
		last, err := s.lastUnder(ctx, tx, noteID)
		if err != nil {
			return err
		}
		for i, p := range parts {
			if last, err = keyAfter(last); err != nil {
				return err
			}
			id := uuid.NewString()
			if err := add(s.serverOp("note", id, map[string]any{
				"created_by": userID, "subnotebook_id": note.values["subnotebook_id"], "unfiled_by": note.values["unfiled_by"],
				"parent_id": noteID, "title": p.title, "sort_key": last, "archived_at": note.values["archived_at"]})); err != nil {
				return err
			}
			to, err := loadRow(ctx, tx, d.Dialect, e, id)
			if err != nil {
				return err
			}
			// Each part has its own copies, though two of them show one picture.
			c.ids = nil
			named := attrsText(p.blocks)
			if err := c.rows(ctx, noteID, to, []string{"note_attachment", "note_drawing", "drawing_shape", "note_thread", "note_comment"}, func(e *entity, r *row) bool {
				of := r.id
				switch e.name {
				case "drawing_shape":
					of, _ = r.values["drawing_id"].(string)
				case "note_thread":
					at, ok := goes[r.id]
					return ok && at == i
				case "note_comment":
					thread, _ := r.values["thread_id"].(string)
					at, ok := goes[thread]
					return ok && at == i
				}
				return strings.Contains(named, of)
			}); err != nil {
				return err
			}
			next := &ydoc.Node{Type: "doc", Content: slices.Clone(style)}
			for _, n := range p.blocks {
				next.Content = append(next.Content, c.renamedIn(n))
			}
			if len(p.blocks) > 0 {
				if err := s.writeDoc(ctx, q, tx, v, notebookID, id, nil, next, now); err != nil {
					return err
				}
			}
			made = append(made, id)
		}
		// One without a title goes by its first words, which may just have left it.
		if title, _ := note.values["title"].(string); title == "" && note.values["day"] == nil {
			if name := nameOf(note.values); name != notename.Untitled {
				if err := add(s.serverOp("note", noteID, map[string]any{"title": name})); err != nil {
					return err
				}
			}
		}
		if len(before) == 0 {
			before = []*ydoc.Node{paragraph("")}
		}
		if err := s.writeDoc(ctx, q, tx, v, notebookID, noteID, was, &ydoc.Node{Type: "doc", Content: append(style, before...)}, now); err != nil {
			return err
		}
		in := ownScope(e, note)
		for _, t := range threads {
			if _, ok := goes[t.id]; ok {
				if err := s.follow(ctx, q, tx, userID, notebookID, entities["note_thread"], t.id, serverHLC(now), map[string]any{"deleted_at": now}, in, now); err != nil {
					return err
				}
			}
		}
		return nil
	})
	return made, err
}

// threadsIn says which part each comment goes along with: the first that has the words it
// is on, unless what stays has them. One on the whole note stays too.
func threadsIn(threads []*row, before []*ydoc.Node, parts []partOf) map[string]int {
	words := make([]string, len(parts))
	for i, p := range parts {
		words[i] = noSpaces(p.title) + wordsOf(p.blocks)
	}
	stays := wordsOf(before)
	goes := map[string]int{}
	for _, t := range threads {
		quote, _ := t.values["quote"].(string)
		if quote = noSpaces(quote); quote == "" || strings.Contains(stays, quote) {
			continue
		}
		if i := slices.IndexFunc(words, func(w string) bool { return strings.Contains(w, quote) }); i >= 0 {
			goes[t.id] = i
		}
	}
	return goes
}
