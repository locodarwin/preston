package syncer

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// TrashDays is how long what was deleted can be restored.
const TrashDays = 30

// viaField holds, in a history entry's data, the API token it came through.
const viaField = "_via"

// Someone is what a guest sees for someone they share no project with.
const Someone = "Someone"

// hiddenFrom is who a viewer may not name: for a guest, those that
// accounts.People leaves out; nobody for anyone else.
func (s *Service) hiddenFrom(ctx context.Context, v *viewer, libraryID string) (map[string]bool, error) {
	if !v.guest() {
		return nil, nil
	}
	met, err := access.Meet(ctx, s.st, libraryID, v.userID)
	if err != nil {
		return nil, err
	}
	hidden := map[string]bool{}
	for id := range met.People {
		if met.Hidden(id) {
			hidden[id] = true
		}
	}
	return hidden, nil
}

// nameFor is a person's name, unless the viewer may not see it.
func nameFor(hidden map[string]bool, actorID, name string) string {
	if hidden[actorID] {
		return Someone
	}
	return name
}

// recordActivity writes what an accepted op did to a section into its
// history, in a form the app can turn into a sentence. Reordering is not
// news, and neither is the text, whose own history is its versions
// (versions.go).
func (s *Service) recordActivity(ctx context.Context, q store.Queries, e *entity, r *row, accepted []string, wasDeleted bool, actor, libraryID string, now time.Time) error {
	if e.name != "section" {
		return nil
	}
	fields := map[string]any{}
	for _, name := range accepted {
		if name != "sort_key" && name != "body" {
			fields[name] = jsonValue(r.values[name])
		}
	}
	if len(fields) == 0 {
		return nil
	}
	kind := "changed"
	switch {
	case !r.exists:
		kind = "created"
	case slices.Contains(accepted, "deleted_at") && r.values["deleted_at"] != nil:
		kind = "deleted"
	case slices.Contains(accepted, "deleted_at") && wasDeleted:
		kind = "restored"
	}
	if via := viaOf(ctx); via != "" {
		fields[viaField] = via
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	// A time-ordered ID keeps events in the order they happened when two
	// share a clock tick, as they can on Windows: the list breaks ties on it.
	return q.InsertActivity(ctx, sqlitedb.InsertActivityParams{
		ID: uuid.Must(uuid.NewV7()).String(), LibraryID: libraryID, SectionID: r.id, ActorID: actor,
		Entity: e.name, EntityID: r.id, Kind: kind, Data: string(data), Now: now,
	})
}

// Event is one entry in a section's history.
type Event struct {
	ID        string         `json:"id"`
	ActorID   string         `json:"actorId"`
	ActorName string         `json:"actorName"`
	Via       string         `json:"via,omitempty"`
	Entity    string         `json:"entity"`
	EntityID  string         `json:"entityId"`
	Kind      string         `json:"kind"`
	Fields    map[string]any `json:"fields"`
	At        time.Time      `json:"at"`
}

// Activity returns a section's history, newest first.
func (s *Service) Activity(ctx context.Context, userID, libraryID, sectionID string) ([]Event, error) {
	return s.activityOf(ctx, userID, libraryID, "section", sectionID)
}

// activityOf is the history of a section, or of a project itself.
func (s *Service) activityOf(ctx context.Context, userID, libraryID, entity, id string) ([]Event, error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities[entity]
	r, err := loadRow(ctx, d, d.Dialect, e, id)
	if err != nil {
		return nil, err
	}
	if !r.exists || r.libraryID != libraryID || !v.sees(ownScope(e, r)) {
		return nil, noSuch(e)
	}
	project := id
	if e.name == "section" {
		project, _ = r.values["project_id"].(string)
	}
	if err := v.mayReadHistory(project); err != nil {
		return nil, err
	}
	held := v.heldBack(e, project)
	rows, err := s.st.ListActivity(ctx, sqlitedb.ListActivityParams{LibraryID: libraryID, SectionID: id, MaxRows: 200})
	if err != nil {
		return nil, err
	}
	hidden, err := s.hiddenFrom(ctx, v, libraryID)
	if err != nil {
		return nil, err
	}
	out := make([]Event, len(rows))
	for i, r := range rows {
		// Someone the viewer may not name goes without their ID too, as
		// the versions have it.
		actor := r.ActorID
		if hidden[actor] {
			actor = ""
		}
		out[i] = Event{ID: r.ID, ActorID: actor, ActorName: nameFor(hidden, r.ActorID, r.ActorName), Entity: r.Entity, EntityID: r.EntityID, Kind: r.Kind, At: r.CreatedAt}
		if err := json.Unmarshal([]byte(r.Data), &out[i].Fields); err != nil {
			return nil, err
		}
		for _, name := range held {
			delete(out[i].Fields, name)
		}
		if via, ok := out[i].Fields[viaField].(string); ok {
			delete(out[i].Fields, viaField)
			if !hidden[r.ActorID] {
				out[i].Via = via
			}
		}
	}
	return out, nil
}

// mayReadHistory refuses someone who sees a book's text the history of it.
func (v *viewer) mayReadHistory(projectID string) error {
	if v.level(projectID, authz.Desk) < authz.See {
		return apperr.New(apperr.Forbidden, "Your role in this book does not allow reading its history.")
	}
	return nil
}

// inTrash are the entities whose deleted rows the trash lists, for people to
// bring back. A deleted jot is only in its writer's.
var inTrash = []string{"series", "project", "section", "space", "page_template", "page", "folder", "file", "jot", "draft"}

// Trash returns the deleted rows of those entities that the user may see and
// Purge has not yet removed, the one the server took last first, each with the time the server took it
// (TrashedAt). Restoring one is an ordinary op setting deleted_at back to
// null.
func (s *Service) Trash(ctx context.Context, userID, libraryID string) ([]Row, error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	since := s.now().Add(-TrashDays * 24 * time.Hour)
	out := []Row{}
	for _, name := range inTrash {
		e := entities[name]
		rows, err := listDeleted(ctx, d, d.Dialect, e, libraryID, since)
		if err != nil {
			return nil, err
		}
		plain := make([]*row, len(rows))
		for i, r := range rows {
			plain[i] = r.row
		}
		scopes, err := scopesOf(ctx, d, d.Dialect, e, plain)
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			if v.sees(scopes[r.id]) {
				snap := v.show(e, r.row)
				at := r.updated.UTC()
				snap.TrashedAt = &at
				out = append(out, snap)
			}
		}
	}
	return out, nil
}

// StorageKeys lists every file in the store that the database still
// names: attachments and pictures.
func (s *Service) StorageKeys(ctx context.Context) (map[string]bool, error) {
	keys, err := s.st.ListStorageKeys(ctx)
	if err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(keys))
	for _, k := range keys {
		out[k] = true
	}
	return out, nil
}

// serverHLC is an HLC for a change the server makes itself.
func serverHLC(now time.Time) string {
	return fmt.Sprintf("%013d-0000-server", now.UnixMilli())
}

// NewAttachment describes a file uploaded to a page, whose row the server
// creates. Its ID is the device's where it named the file in a text, or as a
// page's picture, before it could send it.
type NewAttachment struct {
	ID, PageID, Filename, Mime, StorageKey string
	Size                                   int64
}

// errAttachmentID refuses an ID that stands for another attachment, in the
// same words whichever that is and wherever.
var errAttachmentID = apperr.New(apperr.Conflict, "That attachment_id is in use. Choose another.")

// ErrOtherAttachment is the same refusal, for the ID of the person's own
// attachment given again with another file.
var ErrOtherAttachment = errAttachmentID

// attachedAs is the attachment there already under an ID, when it is this
// one sent again: the same person's, on the same page. Any other is refused.
func (s *Service) attachedAs(ctx context.Context, q querier, userID, libraryID, pageID, id string) (*Row, error) {
	if !idPattern.MatchString(id) {
		return nil, apperr.New(apperr.Invalid, "attachment_id must be an ID of letters, digits and dashes.")
	}
	e := entities["page_attachment"]
	if err := checkNewID(e, &row{id: id}, libraryID, true); err != nil {
		return nil, rejectionError(err)
	}
	r, err := loadRow(ctx, q, s.st.DB().Dialect, e, id)
	if err != nil || !r.exists {
		return nil, err
	}
	if r.libraryID != libraryID || r.values["page_id"] != pageID || r.values["uploaded_by"] != userID {
		return nil, errAttachmentID
	}
	snap := r.snapshot(e)
	return &snap, nil
}

// AttachedBefore is the attachment a device made before under the ID it
// chose, or nil when there is none: it is asked before the bytes are read, so
// that one sent again, its answer lost, is not stored twice. The caller has
// seen that the person may add to the page (CanEditPage), and holds the bytes
// to those kept (ErrOtherAttachment).
func (s *Service) AttachedBefore(ctx context.Context, userID, libraryID, pageID, id string) (*Row, error) {
	return s.attachedAs(ctx, s.st.DB(), userID, libraryID, pageID, id)
}

// CreateAttachment adds the row for a file the user just uploaded, through
// the same merge, checks and log as any op, and returns it. One that is there
// already under the ID the device chose is returned as it is, with a
// storage_key other than a's.
func (s *Service) CreateAttachment(ctx context.Context, userID, libraryID string, a NewAttachment) (*Row, error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	err = s.applyTogether(ctx, v, libraryID, func(_ store.Queries, tx *sql.Tx, add func(Op) error) error {
		// Sent twice at once, the second finds the first's row here.
		if there, err := s.attachedAs(ctx, tx, userID, libraryID, a.PageID, a.ID); err != nil || there != nil {
			return err
		}
		err := add(s.serverOp("page_attachment", a.ID, map[string]any{
			"page_id": a.PageID, "filename": a.Filename, "mime": a.Mime, "size": a.Size,
			"storage_key": a.StorageKey, "uploaded_by": userID, "deleted_at": nil,
		}))
		var rej *rejection
		switch {
		case !errors.As(err, &rej):
			return err
		case rej.code == LockedCode:
			return &apperr.Error{Kind: apperr.Conflict, Message: rej.msg, Code: rej.code}
		default:
			return apperr.New(apperr.Invalid, "%s", rej.msg)
		}
	})
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["page_attachment"]
	r, err := loadRow(ctx, d, d.Dialect, e, a.ID)
	if err != nil {
		return nil, err
	}
	snap := r.snapshot(e)
	return &snap, nil
}

// Attachment returns a page attachment's row, if the user may see it.
func (s *Service) Attachment(ctx context.Context, userID, libraryID, id string) (*Row, error) {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["page_attachment"]
	r, err := loadRow(ctx, d, d.Dialect, e, id)
	if err != nil {
		return nil, err
	}
	in, err := scopeOf(ctx, d, d.Dialect, e, r)
	if err != nil {
		return nil, err
	}
	if !r.exists || r.libraryID != libraryID || r.values["deleted_at"] != nil || !v.sees(in) {
		return nil, apperr.New(apperr.NotFound, "No such attachment.")
	}
	snap := r.snapshot(e)
	return &snap, nil
}

// CanEditPage reports whether the user may add to a page (upload a file).
func (s *Service) CanEditPage(ctx context.Context, userID, libraryID, pageID string) error {
	v, err := s.viewer(ctx, s.st, userID, libraryID)
	if err != nil {
		return err
	}
	d := s.st.DB()
	page, err := loadRow(ctx, d, d.Dialect, entities["page"], pageID)
	if err != nil {
		return err
	}
	in, err := scopeOf(ctx, d, d.Dialect, entities["page"], page)
	if err != nil {
		return err
	}
	if !page.exists || page.libraryID != libraryID || page.values["deleted_at"] != nil || !v.sees(in) {
		return apperr.New(apperr.NotFound, "No such page.")
	}
	return rejectionError(v.mayWriteIn(entities["page_attachment"], in, authz.All, nil))
}

// listDeleted reads the deleted rows the server last wrote since a time,
// the newest first, with that time: what Purge keeps, by the same time it
// goes by, and what something under it keeps longer.
func listDeleted(ctx context.Context, q querier, dialect db.Dialect, e *entity, libraryID string, since time.Time) ([]record, error) {
	kept, args := "updated_at >= ?", []any{libraryID, since}
	if held, more := heldInTrash(e, since); held != "" {
		kept, args = "("+kept+" OR "+held+")", append(args, more...)
	}
	return queryColumns(ctx, q, dialect, e, restColumns(e),
		" WHERE library_id = ? AND deleted_at IS NOT NULL AND "+kept+" ORDER BY updated_at DESC", args...)
}
