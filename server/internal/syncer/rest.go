package syncer

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/ids"
)

// The REST endpoints for synced rows: lists,
// reads and writes of one row at a time. A write is one op through the
// same merge as a push, with the same checks, log, history and pokes;
// what differs is that the server stamps its HLC, and that it can ask
// for its row to exist or not, or to be unchanged since it was read.

// WriteMode says what a REST write does to its row.
type WriteMode int

const (
	// Create makes a new row, and fails if its ID is taken.
	Create WriteMode = iota + 1
	// Update changes a row the caller can see.
	Update
	// Upsert makes a row whose ID is worked out from what it is, or brings
	// back the one that exists. A Create of one becomes it.
	Upsert
	// Delete sets deleted_at, once.
	Delete
)

func (m WriteMode) String() string {
	return [...]string{"", "create", "update", "upsert", "delete"}[m]
}

// restCond is what a REST op needs of its row before it applies.
type restCond struct {
	mode    WriteMode
	ifMatch string
	// filled are the fields of a new row that the request did not give.
	filled []string
}

// Query picks a page of rows. Filters map a field to the value it must
// hold, "" being null (or empty, for a choice that may be).
type Query struct {
	Filters        map[string]string
	IncludeDeleted bool
	After          string
	Limit          int
	// Find searches a list of notes, which then comes in the order of search.
	Find *Finding
}

// Page is a page of rows in ID order, or that of a search. Next is the cursor for the page
// after, or "" when this one came back short.
type Page struct {
	Rows []Record
	Next string
}

// Record is a row as REST shows it: its fields and clocks, and when it
// was made and last changed.
type Record struct {
	Row
	CreatedAt time.Time
	UpdatedAt time.Time
}

// Write is one REST write. Fields are the request's, JSON as sent; ID is
// the path's, or the body's on a create; Key is the Idempotency-Key.
type Write struct {
	Entity  string
	ID      string
	Fields  map[string]json.RawMessage
	Mode    WriteMode
	IfMatch string
	Key     string
}

const (
	// DefaultLimit and MaxLimit bound a page of a list.
	DefaultLimit = 100
	MaxLimit     = 500
)

// ETag stands for a row's clocks: it changes when any field does, and is
// the same on every server process.
func ETag(clocks map[string]string) string {
	raw, _ := json.Marshal(clocks) // map keys are sorted
	sum := sha256.Sum256(raw)
	return `"` + hex.EncodeToString(sum[:])[:16] + `"`
}

// ETagMatches says whether an If-Match or If-None-Match header names an
// ETag (RFC 9110 section 13.1): "*" names any, and a list names each of
// its tags. If-Match compares strongly, so a weak tag (W/"...") never
// matches; If-None-Match compares weakly, ignoring the W/.
func ETagMatches(header, etag string, weak bool) bool {
	header = strings.TrimSpace(header)
	if header == "*" {
		return true
	}
	for _, tag := range strings.Split(header, ",") {
		tag = strings.TrimSpace(tag)
		if strings.HasPrefix(tag, "W/") {
			if !weak {
				continue
			}
			tag = tag[2:]
		}
		if tag == etag {
			return true
		}
	}
	return false
}

// label is an entity's name for messages: "note thread".
func (e *entity) label() string { return strings.ReplaceAll(e.name, "_", " ") }

func noSuch(e *entity) error {
	return apperr.New(apperr.NotFound, "No such %s.", e.label())
}

func restEntity(name string) (*entity, error) {
	e := entities[name]
	if e == nil {
		return nil, apperr.New(apperr.NotFound, "No such endpoint.")
	}
	return e, nil
}

// fieldError is an Invalid error naming a field.
func fieldError(field, format string, args ...any) error {
	return &apperr.Error{Kind: apperr.Invalid, Message: fmt.Sprintf(format, args...), Field: field}
}

// record is a row read with its timestamps.
type record struct {
	*row
	created, updated time.Time
}

// asRecord is a row as REST shows it, with what is worked out from it.
func asRecord(e *entity, r record) Record {
	snap := r.row.snapshot(e)
	if e.name == "note" {
		snap.Fields["name"] = nameOf(r.values)
	}
	return Record{Row: snap, CreatedAt: r.created.UTC(), UpdatedAt: r.updated.UTC()}
}

func queryRecords(ctx context.Context, q querier, dialect db.Dialect, e *entity, where string, args ...any) ([]record, error) {
	return queryColumns(ctx, q, dialect, e, restColumns(e), where, args...)
}

// queryColumns is queryRecords reading cols, which are restColumns(e) in
// order, some perhaps standing in for a column left unread.
func queryColumns(ctx context.Context, q querier, dialect db.Dialect, e *entity, cols []string, where string, args ...any) ([]record, error) {
	rows, err := q.QueryContext(ctx, rebind(dialect, "SELECT "+strings.Join(cols, ", ")+" FROM "+e.table+where), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []record
	for rows.Next() {
		var rec record
		if rec.row, err = scanRow(e, rows.Scan, &rec.created, &rec.updated); err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// Get returns one row the user may see, deleted or not. A row deleted for
// good, in another notebook, or out of the user's sight is NotFound.
func (s *Service) Get(ctx context.Context, userID, notebookID, entity, id string) (*Record, error) {
	e, err := restEntity(entity)
	if err != nil {
		return nil, err
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	recs, err := queryRecords(ctx, d, d.Dialect, e, " WHERE id = ?", id)
	if err != nil {
		return nil, err
	}
	if len(recs) == 0 || recs[0].notebookID != notebookID {
		return nil, noSuch(e)
	}
	if gone, err := isLeft(ctx, d, d.Dialect, e, recs[0].row); err != nil {
		return nil, err
	} else if gone {
		return nil, noSuch(e)
	}
	in, err := scopeOf(ctx, d, d.Dialect, e, recs[0].row)
	if err != nil {
		return nil, err
	}
	if !v.sees(in) {
		return nil, noSuch(e)
	}
	out := asRecord(e, recs[0])
	return &out, nil
}

// filterable says whether a list can be filtered on a field: references,
// people, choices, flags and days.
func filterable(f *field) bool {
	switch f.kind {
	case kRef, kSelf, kEnum, kBool:
		return true
	}
	return f.name == "day"
}

// marks is n placeholders, "?, ?, ?".
func marks(n int) string { return strings.TrimSuffix(strings.Repeat("?, ", n), ", ") }

// listWhere is the WHERE clause, and its arguments, for the rows of a
// list the viewer sees. Visibility is decided in the SQL, so every page
// is full and the cursor is exact.
func listWhere(e *entity, v *viewer, notebookID string, q Query) (where string, args []any, err error) {
	conds := []string{"notebook_id = ?", "id > ?"}
	args = []any{notebookID, q.After}
	if !q.IncludeDeleted {
		conds = append(conds, "deleted_at IS NULL")
	} else if cond, more := notLeft(e, notebookID); cond != "" {
		conds, args = append(conds, cond), append(args, more...)
	}
	if cond, more := seenWhere(e, v, notebookID, e.table, !q.IncludeDeleted, 0); cond != "" {
		conds = append(conds, cond)
		args = append(args, more...)
	}
	for _, name := range slices.Sorted(maps.Keys(q.Filters)) {
		value := q.Filters[name]
		f := e.field(name)
		if f == nil || !filterable(f) {
			return "", nil, fieldError(name, "A list of %s rows cannot be filtered on %q.", e.label(), name)
		}
		if value == "" {
			if f.nullable {
				conds = append(conds, name+" IS NULL")
				continue
			}
			if !slices.Contains(f.enum, "") {
				return "", nil, fieldError(name, "%s: must not be empty", name)
			}
		}
		raw := json.RawMessage(strconv.Quote(value))
		if f.kind == kBool {
			raw = json.RawMessage(value)
		}
		val, err := decode(f, raw)
		if err != nil {
			return "", nil, fieldError(name, "%s: %v", name, err)
		}
		conds = append(conds, name+" = ?")
		args = append(args, val)
	}
	return " WHERE " + strings.Join(conds, " AND "), args, nil
}

// List returns a page of the rows the user may see, in ID order.
func (s *Service) List(ctx context.Context, userID, notebookID, entity string, q Query) (Page, error) {
	e, err := restEntity(entity)
	if err != nil {
		return Page{}, err
	}
	if q.Limit == 0 {
		q.Limit = DefaultLimit
	}
	if q.Limit < 1 || q.Limit > MaxLimit {
		return Page{}, fieldError("limit", "limit must be from 1 to %d.", MaxLimit)
	}
	if q.After != "" && !idPattern.MatchString(q.After) {
		return Page{}, fieldError("after", "after must be the ID of the last row of the page before.")
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return Page{}, err
	}
	if q.Find != nil && e.name == "note" {
		return s.findNotes(ctx, v, notebookID, q)
	}
	d := s.st.DB()
	where, args, err := listWhere(e, v, notebookID, q)
	if err != nil {
		return Page{Rows: []Record{}}, err
	}
	recs, err := queryRecords(ctx, d, d.Dialect, e, where+" ORDER BY id LIMIT ?", append(args, q.Limit)...)
	if err != nil {
		return Page{}, err
	}
	rows, err := s.seen(ctx, e, v, recs)
	if err != nil {
		return Page{}, err
	}
	page := Page{Rows: rows}
	if len(recs) == q.Limit {
		page.Next = recs[len(recs)-1].id
	}
	return page, nil
}

// seen is the rows of recs the viewer sees, as REST shows them. The SQL
// decided who sees what; this checks it again, row by row.
func (s *Service) seen(ctx context.Context, e *entity, v *viewer, recs []record) ([]Record, error) {
	d := s.st.DB()
	rows := make([]*row, len(recs))
	for i, r := range recs {
		rows[i] = r.row
	}
	scopes, err := scopesOf(ctx, d, d.Dialect, e, rows)
	if err != nil {
		return nil, err
	}
	out := make([]Record, 0, len(recs))
	for _, r := range recs {
		if !v.sees(scopes[r.id]) {
			// The SQL let it through: it moved between the two reads, or the
			// SQL is wrong. Either way it is left out, and said in the log.
			s.log.Warn("a REST list left out a row its query let through", "entity", e.name, "row", r.id, "user", v.userID)
			continue
		}
		out = append(out, asRecord(e, r))
	}
	return out, nil
}

// Write makes, changes or deletes one row, through the merge. It returns
// the row as it stands afterward, and whether this write made it.
func (s *Service) Write(ctx context.Context, userID, notebookID string, w Write) (*Record, bool, error) {
	e, err := restEntity(w.Entity)
	if err != nil {
		return nil, false, err
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, false, err
	}
	fields := maps.Clone(w.Fields)
	if fields == nil {
		fields = map[string]json.RawMessage{}
	}
	creating := w.Mode == Create || w.Mode == Upsert
	me, _ := json.Marshal(v.actor)
	// Fields that name their maker can only name the caller. Checked
	// before an ID is worked out from one, so naming someone else learns
	// nothing about their rows.
	for _, f := range e.fields {
		raw, given := fields[f.name]
		if f.kind != kSelf || !given {
			continue
		}
		var who *string
		if json.Unmarshal(raw, &who) != nil || who != nil && *who != v.self(e, &f) {
			return nil, false, &apperr.Error{Kind: apperr.Forbidden, Message: f.name + " must be you.", Field: f.name}
		}
	}
	if creating {
		// Whoever makes a row is its author, or its maker.
		for _, f := range e.fields {
			if _, given := fields[f.name]; f.kind == kSelf && !given && f.required {
				fields[f.name] = me
			}
		}
	}
	if creating && e.name == "note" {
		if err := s.startWithTags(ctx, v, notebookID, fields); err != nil {
			return nil, false, err
		}
	}
	id := w.ID
	serverID := false
	workedOut := ""
	if creating {
		if e.name == "note" {
			workedOut, err = s.dayFor(ctx, v, notebookID, fields)
		} else if workedOut, err = workedIDFor(e, notebookID, fields); workedOut != "" {
			w.Mode = Upsert
		}
		if err != nil {
			return nil, false, err
		}
	}
	switch {
	case !creating:
		if !idPattern.MatchString(id) {
			return nil, false, noSuch(e)
		}
	case workedOut != "":
		if id != "" && id != workedOut {
			return nil, false, fieldError("id", "A %s's id is made from %s (%s); leave it out.", e.label(), workedIDs[e.name].from, workedOut)
		}
		id = workedOut
	case id != "":
		if !idPattern.MatchString(id) {
			return nil, false, fieldError("id", "id: is not a valid ID")
		}
	case w.Key != "":
		// A retry of the same create names the same row, so it finds its
		// op already applied rather than making a second row.
		id = ids.HashID("rest\n" + v.actor + "\n" + notebookID + "\n" + e.name + "\n" + w.Key)
		serverID = true
	default:
		id = uuid.NewString()
		serverID = true
	}
	opID := uuid.NewString()
	if w.Key != "" {
		// Scoped to its user and target: applied_ops is shared by every
		// notebook.
		sum := sha256.Sum256([]byte(strings.Join([]string{v.actor, notebookID, w.Mode.String(), e.name, id, w.Key}, "\n")))
		opID = "rest-" + hex.EncodeToString(sum[:])[:40]
	}
	if w.Mode == Delete {
		at, _ := json.Marshal(s.now().UTC().Format(time.RFC3339Nano))
		fields = map[string]json.RawMessage{"deleted_at": at}
	}

	op := Op{OpID: opID, Entity: e.name, ID: id, Fields: fields, rest: &restCond{mode: w.Mode, ifMatch: w.IfMatch}, serverID: serverID}
	ctx, rules := s.thenRules(ctx, userID)
	defer rules()
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return nil, false, err
	}
	res, changed, err := s.apply(ctx, v, notebookID, op)
	if db.IsUniqueViolation(err) {
		return nil, false, apperr.New(apperr.Conflict, "A %s with that ID already exists.", e.label())
	}
	if err != nil {
		return nil, false, err
	}
	if changed {
		if err := s.changed(ctx, notebookID, since); err != nil {
			return nil, false, err
		}
	}
	if res.Status == "rejected" {
		if res.reason == nil {
			return nil, false, apperr.New(apperr.Invalid, "%s", res.Message)
		}
		if e.name == "note" && workedOut != "" && res.reason.kind == apperr.Conflict && res.reason.field == "id" {
			return s.dayThere(ctx, v, notebookID, id, opID)
		}
		return nil, false, &apperr.Error{Kind: res.reason.kind, Message: res.reason.msg, Field: res.reason.field, Code: res.reason.code}
	}
	rec, err := s.recordOf(ctx, v, e, notebookID, id)
	if err == nil && rules() {
		rec = s.afterRules(ctx, v, notebookID, rec)
	}
	return rec, err == nil && res.created, err
}

// afterRules is a note as someone's rules left it, or as it was for an agent out of whose
// places they moved it.
func (s *Service) afterRules(ctx context.Context, v *viewer, notebookID string, rec *Record) *Record {
	if now, err := s.recordOf(ctx, v, entities["note"], notebookID, rec.ID); err == nil {
		return now
	}
	return rec
}

// recordOf is a row as it is now, if the viewer sees it. A retry answered from the
// applied op never reached the checks: someone who has since lost the subnotebook must
// not read the row now.
func (s *Service) recordOf(ctx context.Context, v *viewer, e *entity, notebookID, id string) (*Record, error) {
	d := s.st.DB()
	recs, err := queryRecords(ctx, d, d.Dialect, e, " WHERE id = ?", id)
	if err != nil {
		return nil, err
	}
	if len(recs) == 0 || recs[0].notebookID != notebookID {
		return nil, noSuch(e)
	}
	in, err := scopeOf(ctx, d, d.Dialect, e, recs[0].row)
	if err != nil {
		return nil, err
	}
	if !v.sees(in) {
		return nil, noSuch(e)
	}
	out := asRecord(e, recs[0])
	return &out, nil
}

// workedIDFor is the ID a create's fields make, or "" for an entity, or a
// row of it, whose ID is drawn. A row whose ID is worked out needs what it
// is made from.
func workedIDFor(e *entity, notebookID string, fields map[string]json.RawMessage) (string, error) {
	made, ok := workedIDs[e.name]
	if !ok {
		return "", nil
	}
	values := map[string]any{}
	for i := range e.fields {
		f := &e.fields[i]
		raw, given := fields[f.name]
		if !given {
			if f.required && f.name != "sort_key" {
				return "", fieldError(f.name, "A new %s needs %s.", e.label(), f.name)
			}
			continue
		}
		val, err := decode(f, raw)
		if err != nil {
			return "", fieldError(f.name, "%s: %v", f.name, err)
		}
		values[f.name] = val
	}
	var rej *rejection
	if errors.As(checkOneList(e, &row{values: values}), &rej) {
		return "", fieldError(rej.field, "%s", rej.msg)
	}
	id := workedIDOf(e, notebookID, values)
	if id == "" && !made.mayBeDrawn {
		return "", apperr.New(apperr.Invalid, "A %s's id is made from %s.", e.label(), made.from)
	}
	return id, nil
}

// prepareREST runs inside a REST op's transaction, after its row is
// loaded (and locked): it checks the op's condition, gives a new row
// every field it was not given, and stamps the op.
func (s *Service) prepareREST(ctx context.Context, tx *sql.Tx, dialect db.Dialect, v *viewer, e *entity, r *row, op *Op, notebookID string, now time.Time) error {
	c := op.rest
	visible := false
	if r.exists && r.notebookID == notebookID {
		in, err := scopeOf(ctx, tx, dialect, e, r)
		if err != nil {
			return err
		}
		visible = v.sees(in)
	}
	switch {
	case c.mode == Create && r.exists:
		// Whichever notebook has it.
		return refuse(apperr.Conflict, "id", "A %s with that ID already exists.", e.label())
	case (c.mode == Update || c.mode == Delete) && !visible, c.mode == Upsert && r.exists && !visible:
		// Missing, elsewhere and out of sight look the same.
		return refuse(apperr.NotFound, "", "No such %s.", e.label())
	case c.ifMatch != "" && r.exists && !ETagMatches(c.ifMatch, ETag(r.snapshot(e).Clocks), false):
		return refuse(apperr.PreconditionFailed, "", "This %s changed since that version was read; get it again and retry.", e.label())
	}
	fields := maps.Clone(op.Fields)
	if c.mode == Delete && r.values["deleted_at"] != nil {
		// Deleted already: it keeps the time it was deleted, but this
		// delete is the newest word on it, over a restore made offline
		// before it.
		fields["deleted_at"], _ = json.Marshal(jsonValue(r.values["deleted_at"]))
	}
	if body, given := fields["body"]; e.name == "note_comment" && r.exists && given {
		// As the app does: a comment whose words change is marked edited.
		if _, marked := fields["edited_at"]; !marked {
			if val, err := decode(e.field("body"), body); err == nil && !sameValue(r.values["body"], val) {
				fields["edited_at"], _ = json.Marshal(now.UTC().Format(time.RFC3339Nano))
			}
		}
	}
	if !r.exists {
		// A row made through REST carries every field, so every device
		// holds all of it from the change log alone.
		for _, f := range e.fields {
			if _, given := fields[f.name]; given || f.serverSet {
				continue
			}
			if f.name == "sort_key" {
				key, err := nextSortKey(ctx, tx, dialect, v, e, fields, notebookID)
				if err != nil {
					return err
				}
				fields[f.name], _ = json.Marshal(key)
				continue
			}
			if def, ok := defaultOf(&f); ok {
				fields[f.name], _ = json.Marshal(def)
				c.filled = append(c.filled, f.name)
			}
		}
	} else if c.mode == Upsert {
		// Making it again brings it back, and changes only what it is given:
		// it stays whoever's made it first.
		if _, given := fields["deleted_at"]; !given {
			fields["deleted_at"] = json.RawMessage("null")
		}
		for _, f := range e.fields {
			if f.kind == kSelf && f.immutable {
				delete(fields, f.name)
			}
		}
	}
	if e.name == "note" && r.exists && r.values["parent_id"] == nil && fields["parent_id"] == nil &&
		(fields["subnotebook_id"] != nil || fields["unfiled_by"] != nil) {
		// It goes to the top of there: a move under another note that a device
		// made before this one is no news any more.
		fields["parent_id"] = json.RawMessage("null")
	}
	op.Fields = fields
	op.HLC = stampAfter(now, r.clocks, slices.Collect(maps.Keys(fields)))
	return nil
}

// defaultOf is the value a new row gets for a field not given: its def,
// or null for a nullable one. Required fields have none, nor has one
// that the server gives a person.
func defaultOf(f *field) (any, bool) {
	switch {
	case f.required, f.kind == kUser:
		return nil, false
	case f.def != nil:
		return f.def, true
	case f.nullable:
		return nil, true
	}
	return nil, false
}

// nextSortKey is a key after every valid key of the rows a new one of these
// fields is listed with, so that it lands last there. Only rows the viewer sees
// count: a key made after others would tell that they are there. Keys are checked
// on every write, but a row from before that may hold one the server cannot
// follow, which is passed over.
func nextSortKey(ctx context.Context, tx *sql.Tx, dialect db.Dialect, v *viewer, e *entity, fields map[string]json.RawMessage, notebookID string) (string, error) {
	ref := func(name string) string {
		var id string
		_ = json.Unmarshal(fields[name], &id) // what is no ID is refused later on
		return id
	}
	var last string
	var err error
	switch {
	case e.name == "note":
		last, err = lastSortKeyAt(ctx, tx, dialect, v, notebookID, ref("subnotebook_id"), ref("parent_id"))
	case e.parent != "":
		last, err = lastKey(ctx, tx, dialect, v, e, notebookID, e.parent+" = ?", ref(e.parent))
	default:
		last, err = lastKey(ctx, tx, dialect, v, e, notebookID, "")
	}
	if err != nil {
		return "", err
	}
	key, err := keyAfter(last)
	if err != nil {
		return "", refuse(apperr.Invalid, "sort_key", "Give sort_key; this list holds a key the server cannot follow.")
	}
	return key, nil
}

// lastKey is the largest key the server can follow among an entity's rows in a
// notebook that the viewer sees and that the condition holds for, or "" for none.
func lastKey(ctx context.Context, tx querier, dialect db.Dialect, v *viewer, e *entity, notebookID, where string, args ...any) (string, error) {
	// Keys compare byte by byte, as in the app; Postgres would otherwise
	// order them by the database's locale.
	col := "sort_key"
	if dialect == db.Postgres {
		col = `sort_key COLLATE "C"`
	}
	conds, all := []string{"notebook_id = ?"}, []any{notebookID}
	if where != "" {
		conds, all = append(conds, where), append(all, args...)
	}
	if cond, more := seenWhere(e, v, notebookID, e.table, false, 0); cond != "" {
		conds, all = append(conds, cond), append(all, more...)
	}
	from := " FROM " + e.table + " WHERE " + strings.Join(conds, " AND ")
	var top sql.NullString
	if err := tx.QueryRowContext(ctx, rebind(dialect, "SELECT MAX("+col+")"+from), all...).Scan(&top); err != nil {
		return "", err
	}
	if top.String == "" || validateKey(top.String) == nil {
		return top.String, nil
	}
	// The rare case: MAX gave one it cannot follow.
	keys, err := queryIDs(ctx, tx, rebind(dialect, "SELECT sort_key"+from+" ORDER BY "+col+" DESC"), all...)
	if err != nil {
		return "", err
	}
	for _, key := range keys {
		if validateKey(key) == nil {
			return key, nil
		}
	}
	return "", nil
}

// restNode is the node of the HLCs REST writes are stamped with.
const restNode = "api"

// stampAfter is a REST op's HLC: now, or just after the newest clock of
// the fields it writes, whichever is later. A write then never loses to
// one the server already holds (from a device up to maxClockSkew ahead),
// and a skewed clock on one field does not push the rest of the row's
// stamps ahead. A notebook's writes take turns, so of two in one
// millisecond the second observes the first.
func stampAfter(now time.Time, clocks map[string]string, fields []string) string {
	ms, counter := now.UnixMilli(), int64(0)
	for _, name := range fields {
		m := hlcPattern.FindStringSubmatch(clocks[name])
		if m == nil {
			continue
		}
		cms, _ := strconv.ParseInt(m[1], 10, 64)
		cc, _ := strconv.ParseInt(m[2], 16, 64)
		if cms > ms || cms == ms && cc >= counter {
			ms, counter = cms, cc+1
		}
	}
	if counter > 0xffff {
		ms, counter = ms+1, 0
	}
	return fmt.Sprintf("%013d-%04x-%s", ms, counter, restNode)
}

// sameValue says whether a decoded value equals a stored one.
func sameValue(stored, val any) bool {
	switch x := stored.(type) {
	case time.Time:
		y, ok := val.(time.Time)
		return ok && x.Equal(y)
	case jsonText:
		y, ok := val.(jsonText)
		return ok && x == y
	}
	return stored == val
}
