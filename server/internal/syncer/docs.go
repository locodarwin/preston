package syncer

// Live documents. A section's text and a page's body are Yjs documents:
// devices push their edits as rows (section_update, page_update), and the
// server keeps the body column as the document rendered to Markdown, so
// search, the history and the API read plain text. A write to that column
// that is not a Yjs update (REST) becomes one here.

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/ydoc"
)

const (
	// sessionGap: one person's edits to a text this close together are one
	// editing session, and one version in its history (versions.go).
	sessionGap = 5 * time.Minute
	// compactAt is how many rows a document has before the server merges
	// them, once the small ones add up to more than the largest: a merged
	// row is the whole document, so merging is held back until it has
	// been earned, and the log grows by about twice what was typed.
	compactAt = 64
	// maxDocParts and maxDocChars bound a document as a whole: the parts
	// (Yjs structs and delete ranges) and the base64 characters of its live
	// rows together. Every write to a document reads it whole, at a cost in
	// time and memory in line with its parts, so a document past them would
	// make each write to it slow for everyone. Merged, a document is one
	// row, which holds at most ydoc.MaxParts parts and maxRowChars
	// characters; three and four times that leave room for the rows a
	// long-lived document gathers between merges, which come once the
	// small rows outweigh the largest or the document is halfway to a
	// bound. At maxDocParts a document reads in a few tenths of a second.
	maxDocParts = 3 * ydoc.MaxParts
	maxDocChars = 4 * maxRowChars
	// maxRowChars is the most one row's data may hold (entities.go): a body of
	// the most characters one may have, in Japanese, takes 3 MB, which is four
	// million as base64, and this leaves a tenth more for its paragraphs.
	maxRowChars = 4_400_000
	// compactRetry is how long the server waits to merge a document again
	// after a merge that could not be made: the merged row would be too
	// large.
	compactRetry = 15 * time.Minute
)

// FullCode tells a refusal for a document's size apart, in a push's
// results: the device takes back the typing and offers it to copy, as
// for a locked page.
const FullCode = "doc_full"

// RefusedCode tells apart, in a push's results, a row of a document refused
// for what it holds: an update the server can't read, a link whose address
// isn't text, or parts the document never had. The device has the row in
// its copy of the document already, and every later row would build on it
// and be refused too, so it builds the document again from its rows and
// offers the typing to copy, as for FullCode.
const RefusedCode = "doc_refused"

// badUpdate is validUpdate's refusal, which a push names RefusedCode.
type badUpdate string

func (b badUpdate) Error() string { return string(b) }

// docRef names one document: its kind and what it belongs to.
type docRef struct {
	kind docKind
	id   string
}

func (d docRef) key() string { return d.kind.entity + ":" + d.id }

// docKind is one kind of live document: the entity of its rows, the field
// naming what they belong to, and the column its Markdown is kept in.
type docKind struct {
	entity, table, parentField string
	target, field              string
}

var docKinds = []docKind{
	{entity: "section_update", table: "section_updates", parentField: "section_id", target: "section", field: "body"},
	{entity: "page_update", table: "page_updates", parentField: "page_id", target: "page", field: "body"},
}

func kindOfRows(entity string) (docKind, bool) {
	for _, k := range docKinds {
		if k.entity == entity {
			return k, true
		}
	}
	return docKind{}, false
}

func kindOfTarget(entity string) (docKind, bool) {
	for _, k := range docKinds {
		if k.target == entity {
			return k, true
		}
	}
	return docKind{}, false
}

// validUpdate checks a document row's data: base64 of a Yjs update the
// server can read.
func validUpdate(s string) error {
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(b) == 0 {
		return badUpdate("must be a Yjs update as base64")
	}
	if err := ydoc.Check(b); errors.Is(err, ydoc.ErrBadLink) {
		return badUpdate("holds a link whose address is not text")
	} else if err != nil {
		return badUpdate("is not a Yjs update the server can read")
	}
	return nil
}

// docWeight is what a document's live rows hold together: their base64
// characters, and their parts. It reads the rows' data but builds none of
// it, and stops once either is past its bound, so it costs little even
// for a document far past them.
func docWeight(ctx context.Context, tx *sql.Tx, dialect db.Dialect, k docKind, id string) (chars, parts int, err error) {
	rows, err := tx.QueryContext(ctx, rebind(dialect, "SELECT data FROM "+k.table+" WHERE "+k.parentField+" = ? AND deleted_at IS NULL"), id)
	if err != nil {
		return 0, 0, err
	}
	defer func() { _ = rows.Close() }()
	var buf []byte
	for rows.Next() {
		var data sql.RawBytes
		if err := rows.Scan(&data); err != nil {
			return 0, 0, err
		}
		chars += len(data)
		buf = slices.Grow(buf[:0], base64.StdEncoding.DecodedLen(len(data)))[:base64.StdEncoding.DecodedLen(len(data))]
		n, err := base64.StdEncoding.Decode(buf, data)
		if err != nil {
			return 0, 0, fmt.Errorf("%s of %s: %w", k.entity, id, err)
		}
		parts += ydoc.Parts(buf[:n], maxDocParts-parts)
		if chars > maxDocChars || parts > maxDocParts {
			break
		}
	}
	return chars, parts, rows.Err()
}

// roomFor refuses a row of a document that would take it past
// maxDocParts or maxDocChars: before anything reads the document whole,
// so a refusal costs little. data is the row's, as base64; "" asks only
// whether the document is past its bounds already.
func roomFor(ctx context.Context, tx *sql.Tx, dialect db.Dialect, k docKind, id, data string) error {
	chars, parts, err := docWeight(ctx, tx, dialect, k, id)
	if err != nil {
		return err
	}
	chars += len(data)
	if chars <= maxDocChars && parts <= maxDocParts && data != "" {
		if b, err := base64.StdEncoding.DecodeString(data); err == nil {
			parts += ydoc.Parts(b, maxDocParts-parts)
		}
	}
	if chars <= maxDocChars && parts <= maxDocParts {
		return nil
	}
	return &rejection{msg: fullMessage(k, false), kind: apperr.Invalid, field: "data", code: FullCode, full: &docRef{k, id}}
}

// onField puts a refusal on the field a write named (a body), for REST to
// answer with.
func onField(err error, field string) error {
	var rej *rejection
	if errors.As(err, &rej) {
		rej.field = field
	}
	return err
}

// fullMessage says a document is too large to take a change, and whether
// the server has merged its rows since, so the change may fit now.
func fullMessage(k docKind, merged bool) string {
	what := "This " + k.target + " is"
	if merged {
		return what + " too large to take this change, so the server has compacted its history. Try the change again."
	}
	return what + " too large to take more changes."
}

// checkRowOfDoc keeps a document's rows whole: it promises that nobody but
// the server, which does it as it merges them into one, deletes a row that
// others were built on. Text goes by an edit that takes it out.
func checkRowOfDoc(e *entity, name string, val any, op Op) error {
	if _, ok := kindOfRows(e.name); !ok || name != "deleted_at" || val == nil || op.trusted {
		return nil
	}
	return refuse(apperr.Forbidden, name, "Only the server deletes a part of a document.")
}

// bodyTooLong is whether a document says more than its body may hold.
func bodyTooLong(k docKind, md string) bool {
	return utf8.RuneCountInString(md) > entities[k.target].field(k.field).max
}

// checkDocRoom holds a document to its bounds when an op gives it a row,
// new or brought back. The server's own rows are left alone: a merge,
// which takes the document's place, and links renamed, which change
// little; a write of Markdown checks for itself (markdownWritten).
func checkDocRoom(ctx context.Context, tx *sql.Tx, dialect db.Dialect, e *entity, r *row, previous map[string]any, op Op) error {
	k, ok := kindOfRows(e.name)
	if !ok || op.derived || r.values["deleted_at"] != nil || (r.exists && previous["deleted_at"] == nil) {
		return nil
	}
	id, _ := r.values[k.parentField].(string)
	data, _ := r.values["data"].(string)
	return roomFor(ctx, tx, dialect, k, id, data)
}

// afterApply follows an accepted op with what live documents need: a new
// row of a document renders its body, and a write to the body from
// anywhere but a document becomes a row of it.
//
// It also keeps the history of a section's or a page's text, and renames
// the links to either when its title changed. previous is the row as it was,
// news the accepted fields whose value changed.
func (s *Service) afterApply(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, e *entity, r *row, accepted, news []string, previous map[string]any, created bool, op Op, now time.Time) error {
	dialect := s.st.DB().Dialect
	target, isDoc := kindOfTarget(e.name)
	if isDoc && slices.Contains(news, target.field) {
		body, _ := r.values[target.field].(string)
		before, _ := previous[target.field].(string)
		if !created || body != "" {
			if err := recordVersion(ctx, tx, dialect, docRef{target, r.id}, libraryID, v.userID, before, body, op.derived, now); err != nil {
				return err
			}
		}
	}
	if e.name == "section" && slices.Contains(news, "body") && !op.restored {
		body, _ := r.values["body"].(string)
		before, _ := previous["body"].(string)
		if err := s.showPictures(ctx, q, tx, v, libraryID, r.values["project_id"].(string), before, body, now); err != nil {
			return err
		}
	}
	if e.name == "page" && slices.Contains(news, "locked_by") && (!created || r.values["locked_by"] != nil) {
		if err := recordLock(ctx, tx, dialect, libraryID, r.id, v.userID, r.values["locked_by"] != nil, now); err != nil {
			return err
		}
	}
	if isDoc && slices.Contains(news, "title") && !created && !op.derived {
		old, _ := previous["title"].(string)
		title, _ := r.values["title"].(string)
		in, err := scopeOf(ctx, tx, dialect, e, r)
		if err != nil {
			return err
		}
		if err := s.renameLinks(ctx, q, tx, v, libraryID, e.name, r.id, in, old, title, now); err != nil {
			return err
		}
	}
	if op.derived {
		return nil
	}
	if k, ok := kindOfRows(e.name); ok && created && r.values["deleted_at"] == nil {
		id, _ := r.values[k.parentField].(string)
		if op.Restore {
			if err := endSessions(ctx, tx, dialect, docRef{k, id}, now); err != nil {
				return err
			}
		}
		return s.renderDoc(ctx, q, tx, v, libraryID, k, id, r.id, now)
	}
	if isDoc && slices.Contains(accepted, target.field) {
		md, _ := r.values[target.field].(string)
		return s.markdownWritten(ctx, q, tx, v, libraryID, target, r.id, md, now)
	}
	return nil
}

// docRow is one of a document's rows.
type docRow struct {
	id     string
	update []byte
}

func loadDoc(ctx context.Context, tx *sql.Tx, dialect db.Dialect, k docKind, id string) ([]docRow, error) {
	rows, err := tx.QueryContext(ctx, rebind(dialect, "SELECT id, data FROM "+k.table+" WHERE "+k.parentField+" = ? AND deleted_at IS NULL ORDER BY created_at, id"), id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []docRow
	for rows.Next() {
		var id, data string
		if err := rows.Scan(&id, &data); err != nil {
			return nil, err
		}
		b, err := base64.StdEncoding.DecodeString(data)
		if err != nil {
			return nil, fmt.Errorf("%s %s: %w", k.entity, id, err)
		}
		out = append(out, docRow{id, b})
	}
	return out, rows.Err()
}

func updatesOf(rows []docRow) [][]byte {
	out := make([][]byte, len(rows))
	for i, r := range rows {
		out[i] = r.update
	}
	return out
}

// derivedOp applies an op of the server's own for whoever made the change
// it follows, in the same transaction: it is logged, merged and checked
// like any other, and attributed to them.
func (s *Service) derivedOp(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID, entityName, id, hlc string, fields map[string]any, now time.Time) error {
	raw := map[string]json.RawMessage{}
	for k, val := range fields {
		b, err := json.Marshal(val)
		if err != nil {
			return err
		}
		raw[k] = b
	}
	sv := *v
	sv.server = true
	op := Op{OpID: uuid.Must(uuid.NewV7()).String(), Entity: entityName, ID: id, HLC: hlc, Fields: raw, trusted: true, derived: true}
	res := Result{OpID: op.OpID, Status: "applied"}
	var changed, created bool
	return s.applyIn(ctx, q, tx, &sv, libraryID, op, now, &res, &changed, &created)
}

// renderDoc writes a document to its body column as Markdown, when that differs from what the column holds, and
// merges the document's rows once there are enough of them. added is the
// row just made, if any: it is refused if it names parts the document
// does not hold, which Yjs would keep waiting, and every merge with them,
// for good.
func (s *Service) renderDoc(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, k docKind, id, added string, now time.Time) error {
	d := s.st.DB()
	rows, err := loadDoc(ctx, tx, d.Dialect, k, id)
	if err != nil || len(rows) == 0 {
		return err
	}
	var doc *ydoc.Node
	if i := slices.IndexFunc(rows, func(r docRow) bool { return r.id == added }); i >= 0 {
		others := updatesOf(slices.Delete(slices.Clone(rows), i, i+1))
		doc, err = ydoc.ReadAdding(others, rows[i].update)
		if errors.Is(err, ydoc.ErrDangling) {
			return &rejection{msg: "This change builds on edits the server does not have, so it was not saved.", kind: apperr.Invalid, field: "data", code: RefusedCode}
		}
	} else {
		doc, err = ydoc.Read(updatesOf(rows)...)
	}
	if err != nil {
		return err
	}
	md := ydoc.Markdown(doc)
	if bodyTooLong(k, md) {
		// As a document past its bounds, so that the app offers the text
		// back; merging its rows would not make it shorter.
		return &rejection{msg: fullMessage(k, false), kind: apperr.Invalid, field: "data", code: FullCode}
	}
	target, err := loadRow(ctx, tx, d.Dialect, entities[k.target], id)
	if err != nil {
		return err
	}
	if target.exists && target.values[k.field] != md {
		hlc := stampAfter(now, target.clocks, []string{k.field})
		if err := s.derivedOp(ctx, q, tx, v, libraryID, k.target, id, hlc, map[string]any{k.field: md}, now); err != nil {
			return err
		}
	}
	if !dueForMerge(rows) {
		return nil
	}
	_, err = s.compactDoc(ctx, q, tx, v, libraryID, docRef{k, id}, rows, now)
	return err
}

// dueForMerge says whether a document's rows are to be merged: once there
// are compactAt of them and the small ones outweigh the largest, or once
// it is halfway to a bound, so a long-lived document stays well inside
// them.
func dueForMerge(rows []docRow) bool {
	if len(rows) < 2 {
		return false
	}
	largest, total, parts := 0, 0, 0
	for _, r := range rows {
		largest = max(largest, len(r.update))
		total += len(r.update)
		parts += ydoc.Parts(r.update, maxDocParts)
	}
	chars := base64.StdEncoding.EncodedLen(total)
	return (len(rows) >= compactAt && total-largest >= largest) || chars > maxDocChars/2 || parts > maxDocParts/2
}

// compactDoc merges a document's rows into one and deletes the rest. A
// device that pulls the deletes drops the old rows; the merged row
// changes nothing it already holds. The old rows leave the database at
// once: their deletes are in the log, and nothing restores them.
//
// A merge that cannot be made (the merged row would hold more than one
// row may) is left for later: it never fails the op it follows, and the
// document is not tried again for compactRetry. It reports whether the
// rows were merged.
func (s *Service) compactDoc(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, doc docRef, rows []docRow, now time.Time) (bool, error) {
	if len(rows) < 2 || s.compactHeldBack(doc, now) {
		return false, nil
	}
	merged, err := ydoc.Compact(updatesOf(rows)...)
	data := ""
	if err == nil {
		data = base64.StdEncoding.EncodeToString(merged)
		if len(data) > maxRowChars || ydoc.Parts(merged, ydoc.MaxParts) > ydoc.MaxParts {
			err = fmt.Errorf("the merged row would hold %d characters and more than %d parts", len(data), ydoc.MaxParts)
		}
	}
	if err != nil {
		s.holdCompact(doc, now)
		s.log.Warn("a document's rows were left unmerged", "entity", doc.kind.entity, doc.kind.parentField, doc.id, "rows", len(rows), "err", err)
		return false, nil
	}
	k := doc.kind
	id := uuid.Must(uuid.NewV7()).String()
	hlc := serverHLC(now)
	if err := s.derivedOp(ctx, q, tx, v, libraryID, k.entity, id, hlc, map[string]any{
		k.parentField: doc.id, "data": data, "deleted_at": nil,
	}, now); err != nil {
		return false, err
	}
	d := s.st.DB()
	for _, r := range rows {
		// After the row's own clock, which a device may have set a little
		// ahead of the server's.
		old, err := loadRow(ctx, tx, d.Dialect, entities[k.entity], r.id)
		if err != nil {
			return false, err
		}
		stamp := stampAfter(now, old.clocks, []string{"deleted_at"})
		if err := s.derivedOp(ctx, q, tx, v, libraryID, k.entity, r.id, stamp, map[string]any{"deleted_at": now}, now); err != nil {
			return false, err
		}
		if _, err := tx.ExecContext(ctx, rebind(d.Dialect, "DELETE FROM "+k.table+" WHERE id = ?"), r.id); err != nil {
			return false, err
		}
	}
	return true, nil
}

// compactHeldBack says whether a merge of the document failed within
// compactRetry.
func (s *Service) compactHeldBack(doc docRef, now time.Time) bool {
	s.compactMu.Lock()
	defer s.compactMu.Unlock()
	until, ok := s.compactHeld[doc.key()]
	return ok && now.Before(until)
}

func (s *Service) holdCompact(doc docRef, now time.Time) {
	s.compactMu.Lock()
	defer s.compactMu.Unlock()
	if s.compactHeld == nil {
		s.compactHeld = map[string]time.Time{}
	}
	for key, until := range s.compactHeld {
		if !now.Before(until) {
			delete(s.compactHeld, key)
		}
	}
	s.compactHeld[doc.key()] = now.Add(compactRetry)
}

// compactFull merges the rows of a document that was just refused a row
// for its size, in a transaction of its own, so the next change may fit:
// a document past its bounds (from before they were kept, or by the
// server's own writes) can be edited again once its history is
// compacted. It reports whether the rows were merged; a failure is
// logged, and the refusal stands.
func (s *Service) compactFull(ctx context.Context, v *viewer, libraryID string, doc docRef) bool {
	now := s.now()
	if s.compactHeldBack(doc, now) {
		return false
	}
	merged := false
	err := s.inLibrary(ctx, libraryID, func(q store.Queries, tx *sql.Tx) error {
		rows, err := loadDoc(ctx, tx, s.st.DB().Dialect, doc.kind, doc.id)
		if err != nil {
			return err
		}
		sv := *v
		sv.server = true
		merged, err = s.compactDoc(ctx, q, tx, &sv, libraryID, doc, rows, now)
		return err
	})
	if err != nil {
		s.holdCompact(doc, now)
		s.log.Warn("a full document was not compacted", "entity", doc.kind.entity, doc.kind.parentField, doc.id, "err", err)
		return false
	}
	return merged
}

// freshClient is a Yjs client ID for one write of the server's: no device
// shares it, so the server's edits never collide with a device's.
func freshClient() uint64 {
	var b [4]byte
	_, _ = rand.Read(b[:])
	// Yjs makes client IDs of 32 bits; any but zero will do.
	return uint64(binary.LittleEndian.Uint32(b[:])) | 1
}

// markdownWritten makes a write of Markdown to a document's body column a
// row of its document: the update that
// replaces only the blocks that differ, so an edit a device has not sent
// yet survives unless it was in a changed block. The column keeps what
// was written.
func (s *Service) markdownWritten(ctx context.Context, q store.Queries, tx *sql.Tx, v *viewer, libraryID string, k docKind, id, md string, now time.Time) error {
	d := s.st.DB()
	// A document past its bounds is not read whole for a write of
	// Markdown either, and the row made from it must fit.
	if err := roomFor(ctx, tx, d.Dialect, k, id, ""); err != nil {
		return onField(err, k.field)
	}
	rows, err := loadDoc(ctx, tx, d.Dialect, k, id)
	if err != nil {
		return err
	}
	update, err := ydoc.Replace(updatesOf(rows), ydoc.Parse(md), freshClient())
	if err != nil || update == nil {
		return err
	}
	data := base64.StdEncoding.EncodeToString(update)
	if err := roomFor(ctx, tx, d.Dialect, k, id, data); err != nil {
		return onField(err, k.field)
	}
	return s.derivedOp(ctx, q, tx, v, libraryID, k.entity, uuid.Must(uuid.NewV7()).String(), serverHLC(now), map[string]any{
		k.parentField: id, "data": data, "deleted_at": nil,
	}, now)
}
