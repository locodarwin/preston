package syncer

// Files: a notebook's folders and files, and each subnotebook's, in one tree.
// Notebook Files (subnotebook_id null) is for members; a subnotebook's files are
// its Files tab, and guests see those of the subnotebooks shared with them. A
// folder's parent and a file's folder are in the same subnotebook as it. A
// file's bytes are its versions: the server makes a file with its first
// version on an upload, and a version for each upload after; the newest
// live one is the file's current. Notes link to files (note_file) and show
// the current version. The bytes live in the files store beside
// attachments', and a version made from an attachment (Save to Files)
// shares the attachment's.

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/store"
	"github.com/locodarwin/preston/server/internal/store/sqlitedb"
)

// maxFolderDepth bounds how deep folders go, and how far a check walks up.
const maxFolderDepth = 32

// checkFileName refuses a folder's or file's name that could not be a
// name on a computer's disk: one holding a slash or a control character,
// or one that means "here" or "up".
func checkFileName(name string) error {
	if name == "." || name == ".." {
		return errors.New("cannot be a dot or two dots")
	}
	if strings.ContainsAny(name, "/\\") {
		return errors.New("cannot hold a slash")
	}
	for _, r := range name {
		if r < 32 || r == 127 {
			return errors.New("cannot hold control characters")
		}
	}
	return nil
}

// checkFolder holds a folder to the tree: its parent is in the same
// subnotebook, and is not the folder itself or inside it.
func (s *Service) checkFolder(ctx context.Context, tx *sql.Tx, r *row, accepted []string, notebookID string) error {
	if r.exists && !slices.Contains(accepted, "parent_id") && !slices.Contains(accepted, "subnotebook_id") {
		return nil
	}
	parent, _ := r.values["parent_id"].(string)
	if parent == "" {
		return nil
	}
	d := s.st.DB()
	at := parent
	for depth := range maxFolderDepth + 1 {
		if at == r.id {
			return refuse(apperr.Invalid, "parent_id", "A folder cannot go inside itself.")
		}
		if depth == maxFolderDepth {
			return refuse(apperr.Invalid, "parent_id", "Folders go %d deep at most.", maxFolderDepth)
		}
		f, err := loadRow(ctx, tx, d.Dialect, entities["folder"], at)
		if err != nil {
			return err
		}
		if !f.exists || f.notebookID != notebookID {
			return refuse(apperr.Invalid, "parent_id", "parent_id points at a folder that does not exist.")
		}
		if at == parent && f.values["subnotebook_id"] != r.values["subnotebook_id"] {
			return refuse(apperr.Invalid, "parent_id", "A folder's parent must be in the same subnotebook's files.")
		}
		next, _ := f.values["parent_id"].(string)
		if next == "" {
			return nil
		}
		at = next
	}
	return nil
}

// checkFileFolder holds a file to its folder's subnotebook, when either is set.
func (s *Service) checkFileFolder(ctx context.Context, tx *sql.Tx, r *row, accepted []string) error {
	if r.exists && !slices.Contains(accepted, "folder_id") && !slices.Contains(accepted, "subnotebook_id") {
		return nil
	}
	folder, _ := r.values["folder_id"].(string)
	if folder == "" {
		return nil
	}
	d := s.st.DB()
	f, err := loadRow(ctx, tx, d.Dialect, entities["folder"], folder)
	if err != nil {
		return err
	}
	if f.values["subnotebook_id"] != r.values["subnotebook_id"] {
		return refuse(apperr.Invalid, "folder_id", "A file's folder must be in the same subnotebook's files.")
	}
	return nil
}

// Limits are what whoever runs the Preston allows for files: the bytes a
// notebook's Files may hold in all, old versions included, and the
// largest one file may be. Zero is no limit.
type Limits struct {
	Notebook int64 `json:"notebook"`
	File     int64 `json:"file"`
}

// AllFilesUsed is the bytes a notebook's Files hold: every version not
// deleted, of files in the trash too until they are purged.
func (s *Service) AllFilesUsed(ctx context.Context, notebookID string) (int64, error) {
	return filesUsed(ctx, s.st.DB(), s.st.DB().Dialect, notebookID)
}

// FilesUsed is AllFilesUsed as far as the person asking sees them: how much is in the rest is not a
// guest's to know.
func (s *Service) FilesUsed(ctx context.Context, userID, notebookID string) (int64, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return 0, err
	}
	d := s.st.DB()
	e := entities["file_version"]
	args := []any{notebookID}
	query := "SELECT SUM(size) FROM " + e.table + " WHERE notebook_id = ? AND deleted_at IS NULL"
	if cond, more := seenWhere(e, v, notebookID, e.table, false, 0); cond != "" {
		query += " AND " + cond
		args = append(args, more...)
	}
	var used sql.NullInt64
	err = d.QueryRowContext(ctx, rebind(d.Dialect, query), args...).Scan(&used)
	return used.Int64, err
}

func filesUsed(ctx context.Context, q querier, dialect db.Dialect, notebookID string) (int64, error) {
	var used sql.NullInt64
	err := q.QueryRowContext(ctx, rebind(dialect, "SELECT SUM(size) FROM file_versions WHERE notebook_id = ? AND deleted_at IS NULL"), notebookID).Scan(&used)
	return used.Int64, err
}

// NewFile is a file uploaded to Files: where it goes (a subnotebook's files or,
// with no SubnotebookID, Notebook Files; a folder there or the top), the
// folders below that it comes in (made where none of the name is), its
// name, and its bytes as the store keeps them.
type NewFile struct {
	SubnotebookID, FolderID string
	Dirs                    []string
	Name                    string
	Mime, StorageKey        string
	Size                    int64
	// FileID and VersionID are the rows' IDs where the device chose them, for
	// a file it named in a text before it could send it: both or neither.
	FileID, VersionID string
}

// Upload is what an upload made: the file's row and its new version's.
type Upload struct {
	File    Row `json:"file"`
	Version Row `json:"version"`
}

// errUploadID refuses IDs that stand for another upload, in the same words
// whichever that is and wherever.
var errUploadID = apperr.New(apperr.Conflict, "That file_id or version_id is in use. Choose others.")

// ErrOtherBytes is the same refusal, for IDs of the person's own upload
// given again with another file.
var ErrOtherBytes = errUploadID

// checkUploadIDs holds the IDs a device chose for an upload to what any
// chosen ID is held to.
func checkUploadIDs(fileID, versionID, notebookID string) error {
	if !idPattern.MatchString(fileID) || !idPattern.MatchString(versionID) {
		return apperr.New(apperr.Invalid, "Give file_id and version_id together, each an ID of letters, digits and dashes.")
	}
	for entity, id := range map[string]string{"file": fileID, "file_version": versionID} {
		if err := checkNewID(entities[entity], &row{id: id}, notebookID, "", true); err != nil {
			return rejectionError(err)
		}
	}
	return nil
}

// uploadedAs says whether an upload under these IDs is there already, and
// whether it is this one sent again: the same person's, to the same subnotebook.
// It is one query, so that it sees both rows of an upload that is being made
// meanwhile or neither.
func (s *Service) uploadedAs(ctx context.Context, q querier, userID, notebookID, subnotebookID, fileID, versionID string) (there, same bool, err error) {
	var taken, sent int
	err = q.QueryRowContext(ctx, rebind(s.st.DB().Dialect, `SELECT
		(SELECT COUNT(*) FROM files WHERE id = ?) + (SELECT COUNT(*) FROM file_versions WHERE id = ?),
		(SELECT COUNT(*) FROM file_versions v JOIN files f ON f.id = v.file_id
			WHERE v.id = ? AND f.id = ? AND f.notebook_id = ? AND COALESCE(f.subnotebook_id, '') = ? AND v.uploaded_by = ?)`),
		fileID, versionID, versionID, fileID, notebookID, subnotebookID, actorOf(ctx, userID)).Scan(&taken, &sent)
	return taken > 0, sent > 0, err
}

// SentBefore is the upload a device made before under the IDs it chose, or
// nil when there is none: it is asked before the bytes are read, so that an
// upload sent again, its answer lost, needs no room of its own. The caller
// holds its bytes to those kept (ErrOtherBytes). Otherwise it says whether
// the file may be added, as CanAddFile does.
func (s *Service) SentBefore(ctx context.Context, userID, notebookID string, f NewFile) (*Upload, error) {
	if f.FileID == "" && f.VersionID == "" {
		return nil, s.CanAddFile(ctx, userID, notebookID, f.SubnotebookID, f.FolderID)
	}
	if err := checkUploadIDs(f.FileID, f.VersionID, notebookID); err != nil {
		return nil, err
	}
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	there, same, err := s.uploadedAs(ctx, s.st.DB(), userID, notebookID, f.SubnotebookID, f.FileID, f.VersionID)
	if err != nil {
		return nil, err
	}
	if same && v.sees(filesOf(f.SubnotebookID)) {
		return s.upload(ctx, f.FileID, f.VersionID)
	}
	// Whether they may add a file there comes first: someone who may not is
	// told that, and nothing of the IDs.
	if err := s.CanAddFile(ctx, userID, notebookID, f.SubnotebookID, f.FolderID); err != nil {
		return nil, err
	}
	if there {
		return nil, errUploadID
	}
	return nil, nil
}

// ErrOverLimit is an upload past a notebook's Files limit, and
// ErrFileTooLarge one file larger than one may be.
var (
	ErrOverLimit    = errors.New("over the notebook's files limit")
	ErrFileTooLarge = errors.New("larger than one file may be")
)

// CanAddFile reports whether someone may put files in a subnotebook's files
// (or Notebook Files) and a folder there, before the bytes are read.
func (s *Service) CanAddFile(ctx context.Context, userID, notebookID, subnotebookID, folderID string) error {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return err
	}
	if subnotebookID != "" {
		d := s.st.DB()
		p, err := loadRow(ctx, d, d.Dialect, entities["subnotebook"], subnotebookID)
		if err != nil {
			return err
		}
		if !p.exists || p.notebookID != notebookID || p.values["deleted_at"] != nil || !v.in(subnotebookID).Valid() {
			return apperr.New(apperr.NotFound, "No such subnotebook.")
		}
	}
	in := filesOf(subnotebookID)
	if in == members && !v.inNotebook() {
		return apperr.New(apperr.Forbidden, "Notebook Files are for the notebook's members; guests add files to the subnotebooks shared with them.")
	}
	if err := v.mayWriteIn(entities["file"], in, authz.All, nil); err != nil {
		return rejectionError(err)
	}
	if folderID != "" {
		d := s.st.DB()
		f, err := loadRow(ctx, d, d.Dialect, entities["folder"], folderID)
		if err != nil {
			return err
		}
		if !f.exists || f.notebookID != notebookID || f.values["deleted_at"] != nil || f.values["subnotebook_id"] != nilIfEmpty(subnotebookID) {
			return apperr.New(apperr.NotFound, "No such folder.")
		}
	}
	return nil
}

// CanAddVersion reports whether someone may upload a new version of a file:
// they may add files where it is, and nobody else has it checked out.
func (s *Service) CanAddVersion(ctx context.Context, userID, notebookID, fileID string) error {
	f, err := s.liveFile(ctx, userID, notebookID, fileID)
	if err != nil {
		return err
	}
	subnotebook, _ := f.values["subnotebook_id"].(string)
	folder, _ := f.values["folder_id"].(string)
	if err := s.CanAddFile(ctx, userID, notebookID, subnotebook, folder); err != nil {
		return err
	}
	if holder, _ := f.values["checked_out_by"].(string); holder != "" && holder != actorOf(ctx, userID) {
		err := checkedOut(ctx, s.st, "", userID, holder, f.values["checked_out_at"], s.now(), "A new version can be added once it's checked in.")
		return rejectionError(err)
	}
	return nil
}

// filesOf is the scope of a subnotebook's files, or of Notebook Files.
func filesOf(subnotebookID string) scope {
	if subnotebookID == "" {
		return members
	}
	return scope(subnotebookID)
}

// liveFile is a file someone may see, not in the trash.
func (s *Service) liveFile(ctx context.Context, userID, notebookID, fileID string) (*row, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	d := s.st.DB()
	f, err := loadRow(ctx, d, d.Dialect, entities["file"], fileID)
	if err != nil {
		return nil, err
	}
	if !f.exists || f.notebookID != notebookID || f.values["deleted_at"] != nil || !v.sees(ownScope(entities["file"], f)) {
		return nil, errNoFile
	}
	return f, nil
}

var errNoFile = apperr.New(apperr.NotFound, "No such file.")

// CreateFile makes the rows for a file just uploaded: the folders it came
// in (each found by its name, any case, or made), the file and its first
// version, in one transaction, as ops of the server's for the uploader. An
// upload that is there already under the IDs the device chose is returned as
// it is, with a storage_key other than f's.
func (s *Service) CreateFile(ctx context.Context, userID, notebookID string, f NewFile, limits Limits) (*Upload, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	fileID, versionID := uuid.NewString(), uuid.NewString()
	if f.FileID != "" || f.VersionID != "" {
		if err := checkUploadIDs(f.FileID, f.VersionID, notebookID); err != nil {
			return nil, err
		}
		fileID, versionID = f.FileID, f.VersionID
	}
	err = s.applyTogether(ctx, v, notebookID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		if f.FileID != "" {
			// Sent twice at once, the second finds the first's rows, and
			// the caller holds its bytes to theirs.
			if there, same, err := s.uploadedAs(ctx, tx, userID, notebookID, f.SubnotebookID, fileID, versionID); err != nil || same {
				return err
			} else if there {
				return errUploadID
			}
		}
		if err := s.withinLimit(ctx, tx, notebookID, f.Size, limits); err != nil {
			return err
		}
		folder := f.FolderID
		for _, name := range f.Dirs {
			id, err := s.childFolder(ctx, tx, notebookID, f.SubnotebookID, folder, name)
			if err != nil {
				return err
			}
			if id == "" {
				id = uuid.NewString()
				if err := add(s.serverOp("folder", id, map[string]any{
					"subnotebook_id": nilIfEmpty(f.SubnotebookID), "parent_id": nilIfEmpty(folder), "name": name,
					"made_by": actorOf(ctx, userID), "deleted_at": nil,
				})); err != nil {
					return err
				}
			}
			folder = id
		}
		if err := add(s.serverOp("file", fileID, map[string]any{
			"subnotebook_id": nilIfEmpty(f.SubnotebookID), "folder_id": nilIfEmpty(folder), "name": f.Name,
			"uploaded_by": actorOf(ctx, userID), "deleted_at": nil,
		})); err != nil {
			return err
		}
		return add(s.serverOp("file_version", versionID, map[string]any{
			"file_id": fileID, "number": 1, "mime": f.Mime, "size": f.Size, "storage_key": f.StorageKey,
			"uploaded_by": actorOf(ctx, userID), "deleted_at": nil,
		}))
	})
	if err != nil {
		return nil, err
	}
	return s.upload(ctx, fileID, versionID)
}

// AddFileVersion makes a new version of a file from bytes just uploaded,
// which becomes its current one. With checkIn, the holder's check-out of
// it ends with the upload, in the same transaction.
func (s *Service) AddFileVersion(ctx context.Context, userID, notebookID, fileID, mime, storageKey string, size int64, limits Limits, checkIn bool) (*Upload, error) {
	v, err := s.viewer(ctx, s.st, userID, notebookID)
	if err != nil {
		return nil, err
	}
	if _, err := s.liveFile(ctx, userID, notebookID, fileID); err != nil {
		return nil, err
	}
	versionID := uuid.NewString()
	err = s.applyTogether(ctx, v, notebookID, func(q store.Queries, tx *sql.Tx, add func(Op) error) error {
		d := s.st.DB()
		if err := s.withinLimit(ctx, tx, notebookID, size, limits); err != nil {
			return err
		}
		var last sql.NullInt64
		if err := tx.QueryRowContext(ctx, rebind(d.Dialect, "SELECT MAX(number) FROM file_versions WHERE file_id = ?"), fileID).Scan(&last); err != nil {
			return err
		}
		if err := add(s.serverOp("file_version", versionID, map[string]any{
			"file_id": fileID, "number": last.Int64 + 1, "mime": mime, "size": size, "storage_key": storageKey,
			"uploaded_by": actorOf(ctx, userID), "deleted_at": nil,
		})); err != nil {
			return err
		}
		if !checkIn {
			return nil
		}
		if _, holder, _, _, err := fileHolder(ctx, tx, d.Dialect, fileID); err != nil || holder != actorOf(ctx, userID) {
			return err
		}
		f, err := loadRow(ctx, tx, d.Dialect, entities["file"], fileID)
		if err != nil {
			return err
		}
		// After the check-out it ends, by whatever clock that was made.
		op := s.serverOp("file", fileID, map[string]any{"checked_out_by": nil, "checked_out_at": nil})
		op.HLC = stampAfter(s.now(), f.clocks, []string{"checked_out_by", "checked_out_at"})
		return add(op)
	})
	if err != nil {
		return nil, err
	}
	return s.upload(ctx, fileID, versionID)
}

// SaveToFiles puts a copy of a note's attachment in Files,
// sharing its stored bytes: Save to Files.
func (s *Service) SaveToFiles(ctx context.Context, userID, notebookID, attachmentID, subnotebookID, folderID string, limits Limits) (*Upload, error) {
	a, err := s.Attachment(ctx, userID, notebookID, attachmentID)
	if err != nil {
		return nil, err
	}
	if err := s.CanAddFile(ctx, userID, notebookID, subnotebookID, folderID); err != nil {
		return nil, err
	}
	size, _ := a.Fields["size"].(int64)
	if limits.File > 0 && size > limits.File {
		return nil, ErrFileTooLarge
	}
	name, _ := a.Fields["filename"].(string)
	mime, _ := a.Fields["mime"].(string)
	key, _ := a.Fields["storage_key"].(string)
	return s.CreateFile(ctx, userID, notebookID, NewFile{
		SubnotebookID: subnotebookID, FolderID: folderID, Name: name, Mime: mime, StorageKey: key, Size: size,
	}, limits)
}

// FileVersion returns a version of a file someone may see, for its bytes:
// neither it nor its file deleted.
func (s *Service) FileVersion(ctx context.Context, userID, notebookID, versionID string) (*Row, string, error) {
	d := s.st.DB()
	// First, so that someone who is not in the notebook hears the same of
	// any ID.
	if _, err := s.viewer(ctx, s.st, userID, notebookID); err != nil {
		return nil, "", err
	}
	ver, err := loadRow(ctx, d, d.Dialect, entities["file_version"], versionID)
	if err != nil {
		return nil, "", err
	}
	if !ver.exists || ver.notebookID != notebookID {
		return nil, "", errNoFile
	}
	fileID, _ := ver.values["file_id"].(string)
	f, err := s.liveFile(ctx, userID, notebookID, fileID)
	if err == nil && ver.values["deleted_at"] != nil {
		err = errNoFile
	}
	if err != nil {
		return nil, "", err
	}
	name, _ := f.values["name"].(string)
	snap := ver.snapshot(entities["file_version"])
	return &snap, name, nil
}

// Where is the notebook to look in for a file version or an attachment asked
// for by its address. That names the notebook the note was in when it was
// written into a text, and the note may have moved since: the notebook it is
// in now, for someone who is in that one, and otherwise the one asked for.
func (s *Service) Where(ctx context.Context, userID, notebookID, entity, id string) (string, error) {
	d := s.st.DB()
	r, err := loadRow(ctx, d, d.Dialect, entities[entity], id)
	if err != nil || !r.exists || r.notebookID == notebookID {
		return notebookID, err
	}
	_, err = s.viewer(ctx, s.st, userID, r.notebookID)
	if apperr.KindOf(err) == apperr.NotFound {
		return notebookID, nil
	}
	return r.notebookID, err
}

// withinLimit refuses bytes that would take a notebook's Files past
// its limit.
func (s *Service) withinLimit(ctx context.Context, tx *sql.Tx, notebookID string, size int64, limits Limits) error {
	if limits.Notebook <= 0 {
		return nil
	}
	used, err := filesUsed(ctx, tx, s.st.DB().Dialect, notebookID)
	if err != nil {
		return err
	}
	if used+size > limits.Notebook {
		return ErrOverLimit
	}
	return nil
}

// childFolder is the live folder of a name (any case) in a folder, or at
// the top of a subnotebook's files or Notebook Files; "" if there is none.
func (s *Service) childFolder(ctx context.Context, tx *sql.Tx, notebookID, subnotebookID, parentID, name string) (string, error) {
	d := s.st.DB()
	q := "SELECT id, name FROM folders WHERE notebook_id = ? AND deleted_at IS NULL"
	args := []any{notebookID}
	if subnotebookID == "" {
		q += " AND subnotebook_id IS NULL"
	} else {
		q += " AND subnotebook_id = ?"
		args = append(args, subnotebookID)
	}
	if parentID == "" {
		q += " AND parent_id IS NULL"
	} else {
		q += " AND parent_id = ?"
		args = append(args, parentID)
	}
	rows, err := tx.QueryContext(ctx, rebind(d.Dialect, q+" ORDER BY created_at, id"), args...)
	if err != nil {
		return "", err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, have string
		if err := rows.Scan(&id, &have); err != nil {
			return "", err
		}
		if strings.EqualFold(have, name) {
			return id, nil
		}
	}
	return "", rows.Err()
}

// nilIfEmpty is an ID as a nullable field holds it.
func nilIfEmpty(id string) any {
	if id == "" {
		return nil
	}
	return id
}

// serverOp is an op of the server's making a row with these fields.
func (s *Service) serverOp(entity, id string, fields map[string]any) Op {
	raw := make(map[string]json.RawMessage, len(fields))
	for k, v := range fields {
		b, _ := json.Marshal(v)
		raw[k] = b
	}
	return Op{OpID: uuid.NewString(), Entity: entity, ID: id, HLC: serverHLC(s.now()), Fields: raw, trusted: true}
}

// applyTogether applies the ops build adds, all in one transaction: any
// refused undoes the rest, and comes back as an error for people.
func (s *Service) applyTogether(ctx context.Context, v *viewer, notebookID string, build func(q store.Queries, tx *sql.Tx, add func(Op) error) error) error {
	ctx, rules := s.thenRules(ctx, v.userID)
	defer rules()
	now := s.now()
	since, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	changed := false
	var reset []string
	var moved []movedNote
	var events []noteEvent
	err = s.inNotebook(ctx, notebookID, func(q store.Queries, tx *sql.Tx) error {
		changed, reset, moved, events = false, nil, nil, nil
		return build(q, tx, func(op Op) error {
			res := Result{OpID: op.OpID, Status: "applied"}
			var ch, created bool
			if err := s.applyIn(ctx, q, tx, v, notebookID, op, now, &res, &ch, &created); err != nil {
				return err
			}
			changed = changed || ch
			reset, moved = append(reset, res.reset...), append(moved, res.moved...)
			events = append(events, res.events...)
			return nil
		})
	})
	if err = rejectionError(err); err != nil {
		return err
	}
	s.tellAccessChanged(notebookID, reset)
	s.tellMoved(ctx, notebookID, moved)
	happened(ctx, events)
	if changed {
		return s.changed(ctx, notebookID, since)
	}
	return nil
}

// changed tells the notebook's devices and the watchers that its log grew
// after change number since.
func (s *Service) changed(ctx context.Context, notebookID string, since int64) error {
	seq, err := s.st.GetChangeSeq(ctx, notebookID)
	if err != nil {
		return err
	}
	s.tell(ctx, notebookID, since, seq)
	return nil
}

// rejectionError turns a refused op into an error for people, keeping its
// code (a check-out's, a lock's); anything else comes back as it was.
func rejectionError(err error) error {
	var rej *rejection
	if errors.As(err, &rej) {
		return &apperr.Error{Kind: rej.kind, Message: rej.msg, Field: rej.field, Code: rej.code}
	}
	return err
}

// upload reads back the rows an upload made.
func (s *Service) upload(ctx context.Context, fileID, versionID string) (*Upload, error) {
	d := s.st.DB()
	f, err := loadRow(ctx, d, d.Dialect, entities["file"], fileID)
	if err != nil {
		return nil, err
	}
	ver, err := loadRow(ctx, d, d.Dialect, entities["file_version"], versionID)
	if err != nil {
		return nil, err
	}
	return &Upload{File: f.snapshot(entities["file"]), Version: ver.snapshot(entities["file_version"])}, nil
}

// The instance settings that hold the limits, in bytes.
const (
	notebookLimitKey = "files.notebook_limit"
	fileLimitKey     = "files.file_limit"
)

// FileLimits reads the limits whoever runs the Preston set: none by default.
func (s *Service) FileLimits(ctx context.Context) (Limits, error) {
	var out Limits
	for key, to := range map[string]*int64{notebookLimitKey: &out.Notebook, fileLimitKey: &out.File} {
		v, err := s.st.GetInstanceSetting(ctx, key)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return out, err
		}
		*to, _ = strconv.ParseInt(v, 10, 64)
	}
	return out, nil
}

// SetFileLimits keeps new limits; the caller has checked that whoever asks
// may (an instance admin). Zero or less is no limit.
func (s *Service) SetFileLimits(ctx context.Context, l Limits) error {
	return s.st.InTx(ctx, func(q store.Queries) error {
		for key, v := range map[string]int64{notebookLimitKey: l.Notebook, fileLimitKey: l.File} {
			if v <= 0 {
				if err := q.DeleteInstanceSetting(ctx, key); err != nil {
					return err
				}
				continue
			}
			if err := q.UpsertInstanceSetting(ctx, sqlitedb.UpsertInstanceSettingParams{Key: key, Value: strconv.FormatInt(v, 10), UpdatedAt: store.Now()}); err != nil {
				return err
			}
		}
		return nil
	})
}

// FileBrief is what a notification needs of a file in Files.
type FileBrief struct {
	ID, SubnotebookID, NotebookID, Name string
	// CheckedOutBy is who has it checked out, if anyone, and since when.
	CheckedOutBy string
	CheckedOutAt time.Time
	// Deleted is true for a file in the trash, or in a subnotebook that is.
	Deleted bool
}

// File describes a file in Files, and reports false if there is no such file.
func (s *Service) File(ctx context.Context, fileID string) (FileBrief, bool, error) {
	d := s.st.DB()
	f, err := loadRow(ctx, d, d.Dialect, entities["file"], fileID)
	if err != nil || !f.exists {
		return FileBrief{}, false, err
	}
	b := FileBrief{ID: f.id, NotebookID: f.notebookID}
	b.SubnotebookID, _ = f.values["subnotebook_id"].(string)
	b.Name, _ = f.values["name"].(string)
	b.CheckedOutBy, _ = f.values["checked_out_by"].(string)
	b.CheckedOutAt, _ = f.values["checked_out_at"].(time.Time)
	b.Deleted = f.values["deleted_at"] != nil
	if b.SubnotebookID != "" {
		subnotebook, err := loadRow(ctx, d, d.Dialect, entities["subnotebook"], b.SubnotebookID)
		if err != nil {
			return FileBrief{}, false, err
		}
		b.Deleted = b.Deleted || subnotebook.values["deleted_at"] != nil
	}
	return b, true, nil
}

// CheckoutsDue lists the live files checked out since before a time whose
// holder has not been reminded of that check-out yet (RemindedOfCheckout),
// oldest first, at most limit of them.
func (s *Service) CheckoutsDue(ctx context.Context, before time.Time, limit int) ([]FileBrief, error) {
	d := s.st.DB()
	ids, err := queryIDs(ctx, d, rebind(d.Dialect, `SELECT f.id FROM files f
		WHERE f.checked_out_by IS NOT NULL AND f.checked_out_at <= ? AND f.deleted_at IS NULL
		  AND NOT EXISTS (SELECT 1 FROM file_checkout_reminders r WHERE r.file_id = f.id AND r.reminded_at >= f.checked_out_at)
		ORDER BY f.checked_out_at, f.id LIMIT ?`), before, limit)
	if err != nil {
		return nil, err
	}
	out := make([]FileBrief, 0, len(ids))
	for _, id := range ids {
		b, ok, err := s.File(ctx, id)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, b)
		}
	}
	return out, nil
}
