package syncer

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/locodarwin/preston/server/internal/access"
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// TrashDays is how long what was deleted can be restored.
const TrashDays = 30

// Someone is what a guest sees for someone they share no subnotebook with.
const Someone = "Someone"

// hiddenFrom is who a viewer may not name: for a guest, those that
// accounts.People leaves out; nobody for anyone else.
func (s *Service) hiddenFrom(ctx context.Context, v *viewer, notebookID string) (map[string]bool, error) {
	if !v.guest() {
		return nil, nil
	}
	met, err := access.Meet(ctx, s.st, notebookID, v.userID)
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

// Event is one entry in a subnotebook's own history: that it went to someone else,
// was made private or opened, or came from another notebook.
type Event struct {
	ID        string         `json:"id"`
	ActorID   string         `json:"actorId"`
	ActorName string         `json:"actorName"`
	Kind      string         `json:"kind"`
	Fields    map[string]any `json:"fields"`
	At        time.Time      `json:"at"`
}

// SubnotebookEvents is a subnotebook's own history, newest first, for someone who may
// read it.
func (s *Service) SubnotebookEvents(ctx context.Context, userID, notebookID, subnotebookID string) ([]Event, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["subnotebook"]
	r, err := loadRow(ctx, d, d.Dialect, e, subnotebookID)
	if err != nil {
		return nil, err
	}
	in := ownScope(e, r)
	if !r.exists || r.notebookID != notebookID || !v.sees(in) {
		return nil, noSuch(e)
	}
	if err := v.mayReadHistory(in); err != nil {
		return nil, err
	}
	rows, err := s.st.ListActivity(ctx, sqlitedb.ListActivityParams{NotebookID: notebookID, SubnotebookID: subnotebookID, MaxRows: 200})
	if err != nil {
		return nil, err
	}
	hidden, err := s.hiddenFrom(ctx, v, notebookID)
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
		out[i] = Event{ID: r.ID, ActorID: actor, ActorName: nameFor(hidden, r.ActorID, r.ActorName), Kind: r.Kind, At: r.CreatedAt}
		if err := json.Unmarshal([]byte(r.Data), &out[i].Fields); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// inTrash are the entities whose deleted rows the trash lists, for people to
// bring back. A note of someone's Unfiled is only in theirs.
var inTrash = []string{"subnotebook", "note_template", "note", "folder", "file"}

// Trash returns the deleted rows of those entities that the user may see and
// Purge has not yet removed, the one the server took last first, each with the time the server took it
// (TrashedAt), but for notes that never said anything. Restoring one is an ordinary op setting deleted_at back to
// null.
func (s *Service) Trash(ctx context.Context, userID, notebookID string) ([]Row, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	since := s.now().Add(-TrashDays * 24 * time.Hour)
	out := []Row{}
	for _, name := range inTrash {
		e := entities[name]
		rows, err := listDeleted(ctx, d, d.Dialect, e, notebookID, since)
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
				if e.name == "note" {
					if nothing, err := leftNothing(ctx, d, d.Dialect, r.row); err != nil {
						return nil, err
					} else if nothing {
						continue
					}
				}
				snap := r.row.snapshot(e)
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

// NewAttachment describes a file uploaded to a note, whose row the server
// creates. Its ID is the device's where it named the file in a text, or as a
// note's picture, before it could send it.
type NewAttachment struct {
	ID, NoteID, Filename, Mime, StorageKey string
	Size                                   int64
}

// errAttachmentID refuses an ID that stands for another attachment, in the
// same words whichever that is and wherever.
var errAttachmentID = apperr.New(apperr.Conflict, "That attachment_id is in use. Choose another.")

// ErrOtherAttachment is the same refusal, for the ID of the person's own
// attachment given again with another file.
var ErrOtherAttachment = errAttachmentID

// attachedAs is the attachment there already under an ID, when it is this
// one sent again: the same person's, on the same note. Any other is refused.
func (s *Service) attachedAs(ctx context.Context, q querier, userID, notebookID, noteID, id string) (*Row, error) {
	if !idPattern.MatchString(id) {
		return nil, apperr.New(apperr.Invalid, "attachment_id must be an ID of letters, digits and dashes.")
	}
	e := entities["note_attachment"]
	if err := checkNewID(e, &row{id: id}, notebookID, "", true); err != nil {
		return nil, rejectionError(err)
	}
	r, err := loadRow(ctx, q, s.st.DB().Dialect, e, id)
	if err != nil || !r.exists {
		return nil, err
	}
	if r.notebookID != notebookID || r.values["note_id"] != noteID || r.values["uploaded_by"] != actorOf(ctx, userID) {
		return nil, errAttachmentID
	}
	snap := r.snapshot(e)
	return &snap, nil
}

// AttachedBefore is the attachment a device made before under the ID it
// chose, or nil when there is none: it is asked before the bytes are read, so
// that one sent again, its answer lost, is not stored twice. The caller has
// seen that the person may add to the note (CanEditNote), and holds the bytes
// to those kept (ErrOtherAttachment).
func (s *Service) AttachedBefore(ctx context.Context, userID, notebookID, noteID, id string) (*Row, error) {
	return s.attachedAs(ctx, s.st.DB(), userID, notebookID, noteID, id)
}

// CreateAttachment adds the row for a file the user just uploaded, through
// the same merge, checks and log as any op, and returns it. One that is there
// already under the ID the device chose is returned as it is, with a
// storage_key other than a's.
func (s *Service) CreateAttachment(ctx context.Context, userID, notebookID string, a NewAttachment) (*Row, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	err = s.applyTogether(ctx, v, notebookID, func(_ store.Queries, tx *sql.Tx, add func(Op) error) error {
		// Sent twice at once, the second finds the first's row here.
		if there, err := s.attachedAs(ctx, tx, userID, notebookID, a.NoteID, a.ID); err != nil || there != nil {
			return err
		}
		err := add(s.serverOp("note_attachment", a.ID, map[string]any{
			"note_id": a.NoteID, "filename": a.Filename, "mime": a.Mime, "size": a.Size,
			"storage_key": a.StorageKey, "uploaded_by": actorOf(ctx, userID), "deleted_at": nil,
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
	e := entities["note_attachment"]
	r, err := loadRow(ctx, d, d.Dialect, e, a.ID)
	if err != nil {
		return nil, err
	}
	snap := r.snapshot(e)
	return &snap, nil
}

// Attachment returns a note attachment's row, if the user may see it.
func (s *Service) Attachment(ctx context.Context, userID, notebookID, id string) (*Row, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	e := entities["note_attachment"]
	r, err := loadRow(ctx, d, d.Dialect, e, id)
	if err != nil {
		return nil, err
	}
	in, err := scopeOf(ctx, d, d.Dialect, e, r)
	if err != nil {
		return nil, err
	}
	if !r.exists || r.notebookID != notebookID || r.values["deleted_at"] != nil || !v.sees(in) {
		return nil, apperr.New(apperr.NotFound, "No such attachment.")
	}
	snap := r.snapshot(e)
	return &snap, nil
}

// CanEditNote reports whether the user may add to a note (upload a file).
func (s *Service) CanEditNote(ctx context.Context, userID, notebookID, noteID string) error {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return err
	}
	d := s.st.DB()
	note, err := loadRow(ctx, d, d.Dialect, entities["note"], noteID)
	if err != nil {
		return err
	}
	in, err := scopeOf(ctx, d, d.Dialect, entities["note"], note)
	if err != nil {
		return err
	}
	if !note.exists || note.notebookID != notebookID || note.values["deleted_at"] != nil || !v.sees(in) {
		return apperr.New(apperr.NotFound, "No such note.")
	}
	return rejectionError(v.mayWriteIn(entities["note_attachment"], in, authz.All, nil))
}

// listDeleted reads the deleted rows the server last wrote since a time,
// the newest first, with that time: what Purge keeps, by the same time it
// goes by, and what something under it keeps longer.
func listDeleted(ctx context.Context, q querier, dialect db.Dialect, e *entity, notebookID string, since time.Time) ([]record, error) {
	kept, args := "updated_at >= ?", []any{notebookID, since}
	if held, more := heldInTrash(e, since); held != "" {
		kept, args = "("+kept+" OR "+held+")", append(args, more...)
	}
	return queryColumns(ctx, q, dialect, e, restColumns(e),
		" WHERE notebook_id = ? AND deleted_at IS NOT NULL AND "+kept+" ORDER BY updated_at DESC", args...)
}
