package syncer

// Named drafts: a whole book's text as it was at one moment. The draft is a
// synced row; what is in it is in tables of its own (draft_sections and
// draft_texts), which are written once, in the transaction that makes the
// draft, and never again. No op can name them, and no function here changes
// them, so nobody can change what is in a draft, whatever their role.
//
// A device may freeze its own copy of a book, without a connection, and send
// the draft later as a list of sections and the hashes of their texts. The
// server has most of the texts and asks for the others (TextsMissing); they
// wait in draft_texts until the draft that names them comes.

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
)

const (
	// maxDrafts is how many drafts of a book people may make. Those a restore
	// makes are apart from them: a restore never fails for want of room to
	// keep what it takes the place of.
	maxDrafts = 200
	// maxDraftSections and maxDraftBytes bound one draft, far past any book.
	maxDraftSections = 5_000
	maxDraftBytes    = 50_000_000
	// textGrace is how long a text that no draft has yet waits for one.
	textGrace = 24 * time.Hour
	// MaxTextsAsked is how many texts of a draft may be asked for by hash.
	MaxTextsAsked = 100
)

// DraftBook is what a book's title page said.
type DraftBook struct {
	Title    string `json:"title"`
	Subtitle string `json:"subtitle"`
	Author   string `json:"author"`
}

var draftBookSchema = []string{"type: object", "required: [title, subtitle, author]", "properties:",
	"  title: { type: string }", "  subtitle: { type: string }", "  author: { type: string }"}

// DraftSection is a section as a draft holds it. Words is the server's own
// count, whatever a device sends.
type DraftSection struct {
	ID       string
	ParentID string
	Kind     string
	Role     string
	Title    string
	Synopsis string
	Numbered bool
	Included bool
	SortKey  string
	Hash     string
	Words    int64
	// Trashed says it was in the trash and not in the book: only a draft that
	// a restore made has such sections, which are those it brought back.
	Trashed bool
}

// Spend is asked before a draft is kept or a book restored, with about how
// many bytes that writes, and refuses it with an error. It may be asked more
// than once for one write, each time with all of it so far.
type Spend func(bytes int) error

func (s Spend) of(bytes int) error {
	if s == nil {
		return nil
	}
	return s(bytes)
}

// NewDraft is a draft to make.
type NewDraft struct {
	// ID is the one its device gave it, or "" for the server to.
	ID, ProjectID, Name, Note string
	// MadeAt is when the device froze the book, or zero for now.
	MadeAt time.Time
	// Book is what the title page said on the device, or nil for the
	// project's as it is.
	Book *DraftBook
	// Sections are the book as the device had it, or nil to freeze it as it
	// is on the server.
	Sections []DraftSection
	// Spend is asked for what the draft adds, or nil.
	Spend Spend
}

// TextsMissingCode is the code of a refusal of a draft whose texts the server
// does not have yet.
const TextsMissingCode = "texts_missing"

// TextsMissing refuses a draft for the texts it names that the server lacks,
// by hash. Sent (AddDraftTexts), the same draft can be sent again.
type TextsMissing struct{ Hashes []string }

func (e *TextsMissing) Error() string {
	return fmt.Sprintf("The server does not have %d of the texts in this draft yet.", len(e.Hashes))
}

var (
	errDraftID    = &apperr.Error{Kind: apperr.Conflict, Field: "id", Message: "That id is in use. Choose another."}
	textHash      = regexp.MustCompile(`^[0-9a-f]{64}$`)
	errDraftTrash = apperr.New(apperr.Conflict, "This draft is in the trash. Bring it back first.")
)

// draftID is the ID a new draft gets: the one its maker chose, held to what
// any chosen ID is, or one drawn for it.
func draftID(id, libraryID string) (string, error) {
	if id == "" {
		return uuid.NewString(), nil
	}
	if !idPattern.MatchString(id) {
		return "", fieldError("id", "id must be an ID of letters, digits and dashes.")
	}
	return id, rejectionError(checkNewID(entities["draft"], &row{id: id}, libraryID, true))
}

func hashText(md string) string {
	sum := sha256.Sum256([]byte(md))
	return hex.EncodeToString(sum[:])
}

// deskOf is a live project whose drafts someone may use as much as need says,
// with who they are in it. One they are not told of is answered as one that
// is not there.
func (s *Service) deskOf(ctx context.Context, q store.Queries, tx querier, userID, libraryID, projectID string, need authz.Level) (*viewer, *row, error) {
	v, err := s.viewer(ctx, q, userID, libraryID)
	if err != nil {
		return nil, nil, err
	}
	p, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["project"], projectID)
	if err != nil {
		return nil, nil, err
	}
	if !p.exists || p.libraryID != libraryID || p.values["deleted_at"] != nil || !v.in(projectID).Valid() {
		return nil, nil, errNoProject
	}
	if v.level(projectID, authz.Desk) < need {
		return nil, nil, apperr.New(apperr.Forbidden, "Your role in this book does not allow making or restoring drafts.")
	}
	return v, p, nil
}

// draftFor is a draft someone may read, in the trash or not, with who they
// are there.
func (s *Service) draftFor(ctx context.Context, q store.Queries, tx querier, userID, libraryID, id string) (*viewer, *row, error) {
	v, err := s.viewer(ctx, q, userID, libraryID)
	if err != nil {
		return nil, nil, err
	}
	e := entities["draft"]
	r, err := loadRow(ctx, tx, s.st.DB().Dialect, e, id)
	if err != nil {
		return nil, nil, err
	}
	if !r.exists || r.libraryID != libraryID || !v.sees(ownScope(e, r)) {
		return nil, nil, noSuch(e)
	}
	return v, r, nil
}

// MakeDraft freezes a book. A draft sent again under the same ID, because its
// answer was lost, is answered with the one there; made says which it was.
func (s *Service) MakeDraft(ctx context.Context, userID, libraryID string, n NewDraft) (rec *Record, made bool, err error) {
	e := entities["draft"]
	if n.ID, err = draftID(n.ID, libraryID); err != nil {
		return nil, false, err
	}
	for name, val := range map[string]string{"name": n.Name, "note": n.Note} {
		if err := e.field(name).holds(val); err != nil {
			return nil, false, fieldError(name, "%s: %v", name, err)
		}
	}
	if n.Book != nil {
		p := entities["project"]
		for column, val := range map[string]string{"name": n.Book.Title, "subtitle": n.Book.Subtitle, "author_name": n.Book.Author} {
			if err := p.field(column).holds(val); err != nil {
				return nil, false, fieldError("book", "book: a title, subtitle or author %v", err)
			}
		}
	}
	since, err := s.st.GetChangeSeq(ctx, libraryID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, apperr.New(apperr.NotFound, "No such library.")
	}
	if err != nil {
		return nil, false, err
	}
	err = s.inLibrary(ctx, libraryID, func(q store.Queries, tx *sql.Tx) error {
		made = false
		v, p, err := s.deskOf(ctx, q, tx, userID, libraryID, n.ProjectID, authz.All)
		if err != nil {
			return err
		}
		there, err := s.draftSentAs(ctx, tx, userID, libraryID, n.ProjectID, n.ID, false)
		if err != nil || there {
			return err
		}
		var count int
		if err := tx.QueryRowContext(ctx, rebind(s.st.DB().Dialect, "SELECT COUNT(*) FROM drafts WHERE project_id = ? AND automatic = FALSE AND deleted_at IS NULL"), p.id).Scan(&count); err != nil {
			return err
		}
		if count >= maxDrafts {
			return errDraftsFull
		}
		rows, err := queryRows(ctx, tx, s.st.DB().Dialect, entities["section"], " WHERE project_id = ?", p.id)
		if err != nil {
			return err
		}
		made = true
		if n.Sections == nil {
			n.Sections = liveSections(rows)
		} else if n.Sections, err = inReadingOrder(n.Sections); err != nil {
			return err
		}
		if len(n.Sections) == 0 {
			return apperr.New(apperr.Invalid, "There is nothing in this project to keep yet.")
		}
		if len(n.Sections) > maxDraftSections {
			return fieldError("sections", "A draft holds %d sections at most.", maxDraftSections)
		}
		return s.freeze(ctx, q, tx, v, libraryID, p, rows, n, false, s.now())
	})
	if err != nil {
		return nil, false, rejectionError(err)
	}
	if made {
		if err := s.changed(ctx, libraryID, since); err != nil {
			return nil, false, err
		}
	}
	rec, err = s.draftRecord(ctx, n.ID)
	return rec, made, err
}

var errDraftsFull = apperr.New(apperr.Invalid, "A project holds %d drafts at most. Delete one you no longer need first.", maxDrafts)

// draftSentAs says whether the draft under an ID is the one being made: the
// same person's, of the same book, and made in the same way. Any other is
// refused.
func (s *Service) draftSentAs(ctx context.Context, tx *sql.Tx, userID, libraryID, projectID, id string, automatic bool) (bool, error) {
	r, err := loadRow(ctx, tx, s.st.DB().Dialect, entities["draft"], id)
	if err != nil || !r.exists {
		return false, err
	}
	if r.libraryID != libraryID || r.values["project_id"] != projectID || r.values["created_by"] != userID || r.values["automatic"] != automatic {
		return false, errDraftID
	}
	return true, nil
}

func (s *Service) draftRecord(ctx context.Context, id string) (*Record, error) {
	d := s.st.DB()
	e := entities["draft"]
	found, err := queryColumns(ctx, d, d.Dialect, e, restColumns(e), " WHERE id = ?", id)
	if err != nil {
		return nil, err
	}
	if len(found) == 0 {
		return nil, noSuch(e) // purged since
	}
	return &Record{Row: found[0].snapshot(e), CreatedAt: found[0].created, UpdatedAt: found[0].updated}, nil
}

// freeze makes a draft of a project inside the caller's transaction, so that
// it is there whole or not at all. n.Sections are what it holds, in reading
// order; rows are the project's sections, those in the trash too, for their
// texts. An automatic one is held to no size: a book of any can be restored.
func (s *Service) freeze(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, p *row, rows []*row, n NewDraft, automatic bool, now time.Time) error {
	dialect := s.st.DB().Dialect
	sections := n.Sections
	texts, found, size, err := draftTextsFor(ctx, tx, dialect, p.id, sections, rows)
	if err != nil {
		return err
	}
	if size > maxDraftBytes && !automatic {
		return apperr.New(apperr.Invalid, "This project is too long to keep as a draft.")
	}
	cost := 0
	for i := range sections {
		x := &sections[i]
		x.Words = texts[x.Hash]
		cost += sectionCost + len(x.Title)
	}
	for _, body := range found {
		cost += len(body)
	}
	if err := n.Spend.of(cost); err != nil {
		return err
	}
	if err := keepTexts(ctx, tx, dialect, p.id, found, now); err != nil {
		return err
	}
	book := n.Book
	if book == nil {
		book = titlePage(p)
	}
	raw, err := json.Marshal(book)
	if err != nil {
		return err
	}
	at := n.MadeAt.UTC().Truncate(time.Microsecond)
	if n.MadeAt.IsZero() || at.After(now) {
		at = now // a device's clock may be ahead
	}
	e := entities["draft"]
	r := &row{id: n.ID, libraryID: libraryID, clocks: map[string]string{}, values: map[string]any{
		"project_id": p.id, "name": n.Name, "note": n.Note, "created_by": v.userID, "made_at": at, "words": wordsOfBook(sections),
		"sections": inBook(sections), "book": jsonText(raw), "automatic": automatic, "deleted_at": nil,
	}}
	names := make([]string, len(e.fields))
	for i, f := range e.fields {
		names[i] = f.name
		r.clocks[f.name] = serverHLC(now)
	}
	if err := saveRow(ctx, tx, dialect, e, r, names, now); err != nil {
		return err
	}
	if err := insertSections(ctx, tx, dialect, r.id, p.id, sections); err != nil {
		return err
	}
	if err := showDrawn(ctx, tx, dialect, r.id, p.id); err != nil {
		return err
	}
	return logChange(ctx, q, v.userID, libraryID, e, r, names, ownScope(e, r), now)
}

// sectionCost is about what a section's place in a draft takes to keep, but
// for its title and its texts.
const sectionCost = 400

// titlePage is what a project's title page says now.
func titlePage(p *row) *DraftBook {
	str := func(name string) string { val, _ := p.values[name].(string); return val }
	return &DraftBook{Title: str("name"), Subtitle: str("subtitle"), Author: str("author_name")}
}

// inBook is how many of a draft's sections were in the book, and not in the
// trash.
func inBook(sections []DraftSection) int64 {
	var n int64
	for _, x := range sections {
		if !x.Trashed {
			n++
		}
	}
	return n
}

// insertSections writes what is in a draft, in reading order: the one time
// anything does.
func insertSections(ctx context.Context, tx *sql.Tx, dialect db.Dialect, id, projectID string, sections []DraftSection) error {
	args := make([][]any, len(sections))
	for i, x := range sections {
		args[i] = []any{id, x.ID, projectID, nilIfEmpty(x.ParentID), i, x.Kind, x.Role, x.Title, hashText(x.Synopsis), x.Numbered, x.Included, x.SortKey, x.Hash, x.Trashed}
	}
	return insertMany(ctx, tx, dialect, "draft_sections (draft_id, section_id, project_id, parent_id, position, kind, role, title, synopsis_hash, numbered, included, sort_key, text_hash, trashed)", "", args)
}

// showDrawn marks the pictures of a draft just made that the book's text
// shows: their files are pictures of it (files.in_text), which everyone who
// reads the book has. Naming any other file in a text, one of the notes say,
// shows it to nobody, and a draft of that text does not either.
func showDrawn(ctx context.Context, tx *sql.Tx, dialect db.Dialect, id, projectID string) error {
	_, err := tx.ExecContext(ctx, rebind(dialect, `UPDATE draft_pictures SET shown = TRUE WHERE project_id = ? AND shown = FALSE
		AND hash IN (SELECT text_hash FROM draft_sections WHERE draft_id = ?)
		AND version_id IN (SELECT v.id FROM file_versions v JOIN files f ON f.id = v.file_id WHERE f.project_id = ? AND f.in_text = TRUE)`), projectID, id, projectID)
	return err
}

// asDrafted is a section as a draft of its book has it.
func asDrafted(r *row) DraftSection {
	str := func(name string) string { val, _ := r.values[name].(string); return val }
	return DraftSection{ID: r.id, ParentID: str("parent_id"), Kind: str("kind"), Role: str("role"), Title: str("title"), Synopsis: str("synopsis"),
		Numbered: r.values["numbered"] == true, Included: r.values["included"] == true, SortKey: str("sort_key"), Hash: hashText(str("body")),
		Trashed: r.values["deleted_at"] != nil}
}

// liveSections are what is in a book now, in reading order. One whose parent
// is in the trash shows at the top.
func liveSections(rows []*row) []DraftSection {
	return pick(rows, func(r *row) bool { return r.values["deleted_at"] == nil })
}

// aboutToChange are what a restore of a draft changes in a book: all that is
// in it, and those of the draft that are in the trash, marked so, with what
// they are in.
func aboutToChange(rows []*row, draft []DraftSection) []DraftSection {
	byID := make(map[string]*row, len(rows))
	for _, r := range rows {
		byID[r.id] = r
	}
	taken := make(map[string]bool, len(rows))
	take := func(id string) {
		for r := byID[id]; r != nil && !taken[r.id]; {
			taken[r.id] = true
			parent, _ := r.values["parent_id"].(string)
			r = byID[parent]
		}
	}
	for _, r := range rows {
		if r.values["deleted_at"] == nil {
			take(r.id)
		}
	}
	for _, x := range draft {
		take(x.ID)
	}
	return pick(rows, func(r *row) bool { return taken[r.id] })
}

func pick(rows []*row, in func(*row) bool) []DraftSection {
	out := make([]DraftSection, 0, len(rows))
	there := make(map[string]bool, len(rows))
	for _, r := range rows {
		if in(r) {
			there[r.id] = true
			out = append(out, asDrafted(r))
		}
	}
	for i := range out {
		if !there[out[i].ParentID] {
			out[i].ParentID = ""
		}
	}
	return ordered(out)
}

// ordered puts sections in the order they read, each after the one it is in.
// Any that are in one another, as none should be, come last, at the top.
func ordered(sections []DraftSection) []DraftSection {
	inside := map[string][]DraftSection{}
	for _, x := range sections {
		inside[x.ParentID] = append(inside[x.ParentID], x)
	}
	for _, list := range inside {
		slices.SortFunc(list, func(a, b DraftSection) int {
			return cmp.Or(strings.Compare(a.SortKey, b.SortKey), strings.Compare(a.ID, b.ID))
		})
	}
	out := make([]DraftSection, 0, len(sections))
	placed := make(map[string]bool, len(sections))
	var walk func(parent string)
	walk = func(parent string) {
		for _, x := range inside[parent] {
			if !placed[x.ID] {
				placed[x.ID] = true
				out = append(out, x)
				walk(x.ID)
			}
		}
	}
	walk("")
	for _, x := range sections {
		if !placed[x.ID] {
			placed[x.ID], x.ParentID = true, ""
			out = append(out, x)
			walk(x.ID)
		}
	}
	return out
}

// inReadingOrder checks the sections of a draft and puts them in the order
// they read, each after the one it is in.
func inReadingOrder(sections []DraftSection) ([]DraftSection, error) {
	bad := func(format string, args ...any) error { return fieldError("sections", format, args...) }
	e := entities["section"]
	known, parentOf := make(map[string]bool, len(sections)), make(map[string]string, len(sections))
	for _, x := range sections {
		if !idPattern.MatchString(x.ID) || checkNewID(e, &row{id: x.ID}, "", true) != nil {
			return nil, bad("%q is not the ID of a section.", x.ID)
		}
		if known[x.ID] {
			return nil, bad("Section %s is there twice.", x.ID)
		}
		known[x.ID], parentOf[x.ID] = true, x.ParentID
		if !slices.Contains(sectionKinds, x.Kind) || !slices.Contains(sectionRoles, x.Role) {
			return nil, bad("Section %s has a kind or a role there is no such thing as.", x.ID)
		}
		for name, val := range map[string]string{"title": x.Title, "synopsis": x.Synopsis, "sort_key": x.SortKey} {
			if err := e.field(name).holds(val); err != nil {
				return nil, bad("Section %s: %s: %v", x.ID, name, err)
			}
		}
		if !textHash.MatchString(x.Hash) {
			return nil, bad("Section %s: hash is not a SHA-256 in lower-case hex.", x.ID)
		}
	}
	out := ordered(sections)
	depth := map[string]int{"": 0}
	for i, x := range out {
		above, before := depth[x.ParentID]
		if !before || x.ParentID == "" && parentOf[x.ID] != "" {
			// Its parent is not in the draft, or they are in one another.
			return nil, bad("Every section's parent_id must be a section of the draft that is not inside it, or null.")
		}
		if above >= maxSectionDepth {
			return nil, bad("Sections go %d deep at most.", maxSectionDepth)
		}
		depth[x.ID], out[i].Trashed = above+1, false
	}
	return out, nil
}

// wordsOfBook are the words of a draft, as the app counts a book's
// (web/src/lib/book/words.ts): without front and back matter, and without
// what is left out, each with what is in it, and without what was in the
// trash.
func wordsOfBook(sections []DraftSection) int64 {
	var sum int64
	out := map[string]bool{}
	for _, x := range sections {
		if x.Trashed {
			continue
		}
		out[x.ID] = out[x.ParentID] || !x.Included || x.Kind == "matter"
		if !out[x.ID] {
			sum += x.Words
		}
	}
	return sum
}

// draftTextsFor looks for every text a draft names, and answers how many
// words each has, those that are not in draft_texts yet, and how many bytes
// the draft's texts come to. Those not there yet are taken from the sections
// of the book, live or in the trash; where some are nowhere it refuses with
// what is missing. Only this one book is looked in, so the answer never says
// what another holds. The synopses go with the texts, and are never missing:
// a device sends them with the list.
func draftTextsFor(ctx context.Context, tx *sql.Tx, dialect db.Dialect, projectID string, sections []DraftSection, rows []*row) (texts map[string]int64, found []string, total int64, err error) {
	words, sizes := map[string]int64{}, map[string]int64{}
	have, err := tx.QueryContext(ctx, rebind(dialect, "SELECT hash, words, octet_length(body) FROM draft_texts WHERE project_id = ?"), projectID)
	if err != nil {
		return nil, nil, 0, err
	}
	defer func() { _ = have.Close() }()
	for have.Next() {
		var hash string
		var n, size int64
		if err := have.Scan(&hash, &n, &size); err != nil {
			return nil, nil, 0, err
		}
		words[hash], sizes[hash] = n, size
	}
	if err := have.Err(); err != nil {
		return nil, nil, 0, err
	}
	_ = have.Close()
	wanted := map[string]bool{}
	for _, x := range sections {
		if _, ok := words[x.Hash]; !ok {
			wanted[x.Hash] = true
		}
	}
	if len(wanted) > 0 {
		for _, r := range rows {
			body, _ := r.values["body"].(string)
			if hash := hashText(body); wanted[hash] {
				delete(wanted, hash)
				found = append(found, body)
				words[hash], sizes[hash] = int64(countWords(body)), int64(len(body))
			}
		}
	}
	if len(wanted) > 0 {
		missing := &TextsMissing{}
		for _, x := range sections {
			if wanted[x.Hash] {
				delete(wanted, x.Hash)
				missing.Hashes = append(missing.Hashes, x.Hash)
			}
		}
		return nil, nil, 0, missing
	}
	for _, x := range sections {
		if hash := hashText(x.Synopsis); sizes[hash] == 0 {
			if _, ok := words[hash]; !ok {
				found = append(found, x.Synopsis)
				words[hash], sizes[hash] = int64(countWords(x.Synopsis)), int64(len(x.Synopsis))
			}
		}
		total += sizes[x.Hash] + int64(len(x.Synopsis))
	}
	return words, found, total, nil
}

// keepTexts puts texts in a project's store. One there already stays as it
// is, for a full textGrace from now.
func keepTexts(ctx context.Context, tx *sql.Tx, dialect db.Dialect, projectID string, texts []string, now time.Time) error {
	rows := make([][]any, 0, len(texts))
	var pictures [][]any
	seen := map[string]bool{}
	for _, body := range texts {
		hash := hashText(body)
		if seen[hash] {
			continue
		}
		seen[hash] = true
		rows = append(rows, []any{projectID, hash, body, countWords(body), now})
		for _, id := range versionsIn(body) {
			pictures = append(pictures, []any{projectID, hash, id})
		}
	}
	if err := insertMany(ctx, tx, dialect, "draft_texts (project_id, hash, body, words, created_at)",
		" ON CONFLICT (project_id, hash) DO UPDATE SET created_at = excluded.created_at", rows); err != nil {
		return err
	}
	return insertMany(ctx, tx, dialect, "draft_pictures (project_id, hash, version_id)", " ON CONFLICT (project_id, hash, version_id) DO NOTHING", pictures)
}

// insertMany inserts rows into a table a hundred at a time: a statement for
// each is what makes four hundred scenes slow.
func insertMany(ctx context.Context, tx *sql.Tx, dialect db.Dialect, into, after string, rows [][]any) error {
	for part := range slices.Chunk(rows, 100) {
		var args []any
		values := make([]string, len(part))
		for i, r := range part {
			values[i] = "(" + marks(len(r)) + ")"
			args = append(args, r...)
		}
		if _, err := tx.ExecContext(ctx, rebind(dialect, "INSERT INTO "+into+" VALUES "+strings.Join(values, ", ")+after), args...); err != nil {
			return err
		}
	}
	return nil
}

// DraftText is a text of a draft, or one for a draft to come.
type DraftText struct{ Hash, Text string }

// AddDraftTexts takes the texts a draft of a book was refused for.
func (s *Service) AddDraftTexts(ctx context.Context, userID, libraryID, projectID string, texts []DraftText) error {
	bodies := make([]string, len(texts))
	body := entities["section"].field("body")
	for i, t := range texts {
		// The hash is said too so that a text damaged on its way is not taken
		// for the one that is missing.
		if !utf8.ValidString(t.Text) || hashText(t.Text) != t.Hash {
			return fieldError("texts", "A text does not match its hash.")
		}
		if err := body.holds(t.Text); err != nil {
			return fieldError("texts", "A text %v.", err)
		}
		bodies[i] = t.Text
	}
	if _, err := s.st.GetChangeSeq(ctx, libraryID); errors.Is(err, sql.ErrNoRows) {
		return apperr.New(apperr.NotFound, "No such library.")
	} else if err != nil {
		return err
	}
	return s.inLibrary(ctx, libraryID, func(q store.Queries, tx *sql.Tx) error {
		if _, _, err := s.deskOf(ctx, q, tx, userID, libraryID, projectID, authz.All); err != nil {
			return err
		}
		return keepTexts(ctx, tx, s.st.DB().Dialect, projectID, bodies, s.now())
	})
}

// DraftSections are what is in a draft, in reading order, without the texts:
// those that were in the trash too, marked so.
func (s *Service) DraftSections(ctx context.Context, userID, libraryID, id string) ([]DraftSection, error) {
	d := s.st.DB()
	if _, _, err := s.draftFor(ctx, s.st, d, userID, libraryID, id); err != nil {
		return nil, err
	}
	return draftSections(ctx, d, d.Dialect, id)
}

func draftSections(ctx context.Context, q querier, dialect db.Dialect, id string) ([]DraftSection, error) {
	rows, err := q.QueryContext(ctx, rebind(dialect, `SELECT x.section_id, COALESCE(x.parent_id, ''), x.kind, x.role, x.title, y.body, x.numbered, x.included,
		x.sort_key, x.text_hash, t.words, x.trashed FROM draft_sections x JOIN draft_texts t ON t.project_id = x.project_id AND t.hash = x.text_hash
		JOIN draft_texts y ON y.project_id = x.project_id AND y.hash = x.synopsis_hash
		WHERE x.draft_id = ? ORDER BY x.position`), id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []DraftSection{}
	for rows.Next() {
		var x DraftSection
		if err := rows.Scan(&x.ID, &x.ParentID, &x.Kind, &x.Role, &x.Title, &x.Synopsis, &x.Numbered, &x.Included, &x.SortKey, &x.Hash, &x.Words, &x.Trashed); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// DraftTexts are texts of a draft: all of them, or those asked for that are
// in it.
func (s *Service) DraftTexts(ctx context.Context, userID, libraryID, id string, hashes []string) ([]DraftText, error) {
	d := s.st.DB()
	if _, _, err := s.draftFor(ctx, s.st, d, userID, libraryID, id); err != nil {
		return nil, err
	}
	return draftTexts(ctx, d, d.Dialect, id, hashes)
}

func draftTexts(ctx context.Context, q querier, dialect db.Dialect, id string, hashes []string) ([]DraftText, error) {
	where, args := "", []any{id}
	if len(hashes) > 0 {
		where = " AND t.hash IN (" + marks(len(hashes)) + ")"
		for _, h := range hashes {
			args = append(args, h)
		}
	}
	rows, err := q.QueryContext(ctx, rebind(dialect, `SELECT t.hash, t.body FROM draft_texts t
		WHERE EXISTS (SELECT 1 FROM draft_sections x WHERE x.draft_id = ? AND x.project_id = t.project_id AND x.text_hash = t.hash)`+where+" ORDER BY t.hash"), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []DraftText{}
	for rows.Next() {
		var t DraftText
		if err := rows.Scan(&t.Hash, &t.Text); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// dropTexts deletes the texts of drafts that are gone, and those sent for a
// draft that never came.
func (s *Service) dropTexts(ctx context.Context, now time.Time) error {
	d := s.st.DB()
	const loose = " FROM draft_texts WHERE created_at < ? AND NOT EXISTS (SELECT 1 FROM draft_sections x WHERE x.project_id = draft_texts.project_id AND x.text_hash = draft_texts.hash)" +
		" AND NOT EXISTS (SELECT 1 FROM draft_sections x WHERE x.project_id = draft_texts.project_id AND x.synopsis_hash = draft_texts.hash)"
	before := now.Add(-textGrace)
	libraries, err := queryIDs(ctx, d, rebind(d.Dialect, "SELECT DISTINCT library_id FROM projects WHERE id IN (SELECT project_id"+loose+")"), before)
	if err != nil {
		return err
	}
	for _, id := range libraries {
		// Taking its turn there: a draft being made may be about to name one.
		if err := s.inLibrary(ctx, id, func(_ store.Queries, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE"+loose+" AND project_id IN (SELECT id FROM projects WHERE library_id = ?)"), before, id)
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

// checkDraft holds a draft that comes back from the trash to the most a book
// may have.
func (s *Service) checkDraft(ctx context.Context, tx *sql.Tx, r *row, previous map[string]any) error {
	if !r.exists || previous["deleted_at"] == nil || r.values["deleted_at"] != nil || r.values["automatic"] == true {
		return nil
	}
	var n int
	if err := tx.QueryRowContext(ctx, rebind(s.st.DB().Dialect, "SELECT COUNT(*) FROM drafts WHERE project_id = ? AND automatic = FALSE AND deleted_at IS NULL"), r.values["project_id"]).Scan(&n); err != nil {
		return err
	}
	if n >= maxDrafts {
		return refuse(apperr.Invalid, "deleted_at", "A project holds %d drafts at most.", maxDrafts)
	}
	return nil
}

// drawnInDraft is whether someone may see a file's version because a draft
// they may read shows it: the file may have gone to the trash since. Only a
// picture of the draft's own book's text is shown (showDrawn), so that naming
// another file in a text shows nothing of it.
func (s *Service) drawnInDraft(ctx context.Context, v *viewer, libraryID, versionID string) (bool, error) {
	d := s.st.DB()
	var project string
	err := d.QueryRowContext(ctx, rebind(d.Dialect, `SELECT f.project_id FROM file_versions v JOIN files f ON f.id = v.file_id
		JOIN projects b ON b.id = f.project_id AND b.library_id = ?
		WHERE v.id = ? AND v.id IN (`+picturesInDrafts+`)`), libraryID, versionID).Scan(&project)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil && v.level(project, authz.Desk) >= authz.See, err
}
