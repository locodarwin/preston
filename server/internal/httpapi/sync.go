package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	mimelib "mime"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/files"

	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

func (h *handlers) SyncBootstrap(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, params api.SyncBootstrapParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := syncer.CheckSchema(schemaOf(params.Schema)); err != nil {
		h.fail(w, r, err)
		return
	}
	// The rows are written as they are read, a row at a time: a large
	// notebook's snapshot is megabytes of JSON, and encoding it whole
	// would hold all of it, and its copy, in memory at once.
	started, first := false, true
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	err := h.sync.StreamBootstrap(r.Context(), a.User.ID, notebookID, func(head syncer.SnapshotHead) error {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		started = true
		raw, err := json.Marshal(head)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(w, `%s,"rows":[`, bytes.TrimSuffix(raw, []byte("}")))
		return err
	}, func(row syncer.Row) error {
		buf.Reset()
		if !first {
			buf.WriteByte(',')
		}
		first = false
		if err := enc.Encode(row); err != nil {
			return err
		}
		_, err := w.Write(buf.Bytes())
		return err
	})
	switch {
	case err != nil && !started:
		h.fail(w, r, err)
	case err != nil:
		// The answer is cut short, and must not look whole.
		h.log.Warn("bootstrap cut short", "err", err)
		panic(http.ErrAbortHandler)
	default:
		_, _ = w.Write([]byte("]}\n"))
	}
}

func (h *handlers) SyncChanges(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, params api.SyncChangesParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := syncer.CheckSchema(schemaOf(params.Schema)); err != nil {
		h.fail(w, r, err)
		return
	}
	epoch := ""
	if params.Epoch != nil {
		epoch = *params.Epoch
	}
	if err := h.sync.CheckEpoch(r.Context(), epoch); err != nil {
		h.fail(w, r, err)
		return
	}
	changes, err := h.sync.Pull(r.Context(), a.User.ID, notebookID, params.After)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, changes)
}

// schemaOf is the schema version a read names, 0 when it names none, which
// is no version this server syncs.
func schemaOf(v *api.SyncSchema) int {
	if v == nil {
		return 0
	}
	return *v
}

type pushBody struct {
	// Schema is the app's version of the synced entities, 0 when it names none.
	Schema int `json:"schema"`
	// User is whom the app made the ops as; another account signed in
	// since, in another tab, must not send them as its own.
	User string `json:"user"`
	// Seq is the change number the app has pulled up to, nil from one that
	// does not say.
	Seq *int64 `json:"seq"`
	// Epoch is the sync epoch the app's copy came with, nil from one that
	// does not say.
	Epoch *string     `json:"epoch"`
	Ops   []syncer.Op `json:"ops"`
}

type pushResult struct {
	Results []syncer.Result `json:"results"`
	Seq     int64           `json:"seq"`
}

// maxPush is the most a push may send: any one row fits (a document's holds up
// to 4.4 million characters), so that an edit is refused for what it is and
// not kept on its device for good, with all that came after it.
const maxPush = 8 << 20

func (h *handlers) SyncPush(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	var body pushBody
	if a == nil || !h.decodeLimit(w, r, &body, maxPush) {
		return
	}
	if err := syncer.CheckSchema(body.Schema); err != nil {
		h.fail(w, r, err)
		return
	}
	if body.User != "" && body.User != a.User.ID {
		writeError(w, http.StatusConflict, "other_user", "These changes were made by someone else signed in on this device.")
		return
	}
	// Edits made on a copy from before the database was restored may build
	// on what is no longer here: the app sorts them out first.
	if body.Epoch != nil {
		if err := h.sync.CheckEpoch(r.Context(), *body.Epoch); err != nil {
			h.fail(w, r, err)
			return
		}
	}
	if !h.spend(w, r, a.User.ID, opsSize(body.Ops)) {
		return
	}
	if ok, wait := h.pushWork.Take(a.User.ID, 0); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Your changes are taking the server too much work. Try again in a few minutes.")
		return
	}
	at := int64(syncer.NoSeq)
	if body.Seq != nil {
		at = max(0, *body.Seq)
	}
	if err := syncer.CheckClocks(body.Ops, time.Now()); err != nil {
		h.fail(w, r, err)
		return
	}
	began := time.Now()
	defer func() { h.pushWork.Owe(a.User.ID, time.Since(began).Seconds()) }()
	results, seq, err := h.sync.PushFrom(r.Context(), a.User.ID, notebookID, at, body.Ops)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	for i, res := range results {
		said, was := res.ForApp()
		if was != "" {
			h.log.Warn("sync: an edit was refused", "op", res.OpID, "why", was)
		}
		results[i] = said
	}
	writeJSON(w, http.StatusOK, pushResult{Results: results, Seq: seq})
}

// maxHeld is the most a question about held rows may send: 2,000 rows with a
// few clocks each.
const maxHeld = 4 << 20

// SyncHeld answers someone who is not in the notebook too: as for a notebook
// that never was, unless they show that they had rows of it.
func (h *handlers) SyncHeld(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	var body struct {
		Epoch string           `json:"epoch"`
		Seq   int64            `json:"seq"`
		Rows  []syncer.HeldRow `json:"rows"`
	}
	if a == nil || !h.decodeLimit(w, r, &body, maxHeld) {
		return
	}
	held, err := h.sync.Held(r.Context(), a.User.ID, notebookID, body.Epoch, body.Seq, body.Rows)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, held)
}

// syncSocket upgrades to the WebSocket that nudges clients to pull.
func (h *handlers) syncSocket(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	h.hub.Serve(w, r, a.User.ID, a.Session.ID, h.originHosts)
}

func (h *handlers) ListTrash(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	rows, err := h.sync.Trash(r.Context(), a.User.ID, notebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

// DuplicateNote copies a note, and those under it, beside it.
func (h *handlers) DuplicateNote(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId) {
	a := h.apiUser(w, r, true)
	var body api.DuplicateNoteJSONBody
	if a == nil || r.ContentLength != 0 && !h.decode(w, r, &body) {
		return
	}
	at := ""
	if body.SortKey != nil {
		at = *body.SortKey
	}
	if !h.spendCopy(w, r, a.User.ID, notebookID, []string{noteID}, true) {
		return
	}
	id, err := h.sync.DuplicateNote(r.Context(), a.User.ID, notebookID, noteID, at)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, api.MadeNote{Id: id})
}

// MergeNotes merges other notes into one.
func (h *handlers) MergeNotes(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId) {
	a := h.apiUser(w, r, true)
	var body api.MergeNotesJSONBody
	if a == nil || !h.decode(w, r, &body) || !h.spendCopy(w, r, a.User.ID, notebookID, append([]string{noteID}, body.NoteIds...), false) {
		return
	}
	if err := h.sync.MergeNotes(r.Context(), a.User.ID, notebookID, noteID, body.NoteIds); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// SplitNote splits a note at its headings.
func (h *handlers) SplitNote(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId) {
	a := h.apiUser(w, r, true)
	if a == nil || !h.spendCopy(w, r, a.User.ID, notebookID, []string{noteID}, false) {
		return
	}
	made, err := h.sync.SplitNote(r.Context(), a.User.ID, notebookID, noteID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, api.MadeNotes{Ids: made})
}

func (h *handlers) ListNoteVersions(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId, params api.ListNoteVersionsParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	limit := 0
	if params.Limit != nil {
		if limit = *params.Limit; limit < 1 || limit > 500 {
			writeFieldError(w, "limit", "limit must be from 1 to 500.")
			return
		}
	}
	versions, err := h.sync.NewestVersions(r.Context(), a.User.ID, notebookID, noteID, limit)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, versions)
}

// NameNoteNow names a note's text as it is now.
func (h *handlers) NameNoteNow(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId) {
	a := h.apiUser(w, r, true)
	var body api.NameNoteNowJSONRequestBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	v, err := h.sync.NameNote(r.Context(), a.User.ID, notebookID, noteID, body.Name)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, v)
}

// NameNoteVersion names a version of a note's text, or takes its name off.
func (h *handlers) NameNoteVersion(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId, versionID string) {
	a := h.apiUser(w, r, true)
	var body struct {
		Name *string `json:"name"`
	}
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	// Left out by mistake is not to take it off.
	if body.Name == nil {
		writeFieldError(w, "name", "name must be there, and empty to take it off.")
		return
	}
	v, err := h.sync.NameVersion(r.Context(), a.User.ID, notebookID, noteID, versionID, *body.Name)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

// MaxUpload is the largest attachment accepted.
const MaxUpload = 25 << 20

func (h *handlers) UploadNoteAttachment(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId, params api.UploadNoteAttachmentParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	// Before the note is looked for: this person may not see it.
	if params.User != nil && *params.User != a.User.ID {
		writeError(w, http.StatusConflict, "other_user", "This file was added by someone else signed in on this device.")
		return
	}
	if err := h.sync.CanEditNote(r.Context(), a.User.ID, notebookID, noteID); err != nil {
		h.fail(w, r, err)
		return
	}
	h.upload(w, r, a.User.ID, notebookID, syncer.NewAttachment{NoteID: noteID})
}

// upload saves the file a request sends and adds it to the note the
// attachment names.
func (h *handlers) upload(w http.ResponseWriter, r *http.Request, userID, notebookID string, to syncer.NewAttachment) {
	if !h.uploadLimit.Allow(userID) {
		w.Header().Set("Retry-After", "120")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many files uploaded. Try again later.")
		return
	}
	done, ok := h.uploadTurn(w, userID)
	if !ok {
		return
	}
	defer done()
	if err := h.files.Room(); err != nil {
		h.fail(w, r, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxUpload+1<<20)
	reader, err := r.MultipartReader()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid", "Send the file as multipart/form-data in a field named file.")
		return
	}
	given := false
	for {
		part, err := reader.NextPart()
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid", "No file was sent.")
			return
		}
		if part.FormName() == "attachment_id" {
			to.ID = formField(part)
			given = true
			continue
		}
		if part.FormName() != "file" {
			continue
		}
		if !given {
			to.ID = uuid.NewString()
		} else if before, err := h.sync.AttachedBefore(r.Context(), userID, notebookID, to.NoteID, to.ID); err != nil {
			h.fail(w, r, err)
			return
		} else if before != nil {
			at, _ := before.Fields["storage_key"].(string)
			same, err := h.files.Holds(at, part)
			if err == nil && !same {
				err = syncer.ErrOtherAttachment
			}
			if err != nil {
				h.fail(w, r, err)
				return
			}
			writeJSON(w, http.StatusCreated, before)
			return
		}
		hold, err := h.files.Hold(userID, heldFor(r, MaxUpload))
		if err != nil {
			h.fail(w, r, err)
			return
		}
		defer hold.Release()
		key, size, head, err := hold.Save(part, MaxUpload)
		if errors.Is(err, files.ErrTooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Files can be at most 25 MB.")
			return
		}
		if err != nil {
			h.fail(w, r, err)
			return
		}
		to.Filename = cleanFilename(part.FileName())
		to.Mime, to.StorageKey, to.Size = mediaType(part.Header.Get("Content-Type"), head), key, size
		row, err := h.sync.CreateAttachment(r.Context(), userID, notebookID, to)
		if err != nil {
			h.dropRefused(key, err)
			h.fail(w, r, err)
			return
		}
		if kept, _ := row.Fields["storage_key"].(string); kept != key {
			// Sent twice at once, and the other came first.
			same, err := h.sameFile(kept, key)
			h.dropUpload(key)
			if err == nil && !same {
				err = syncer.ErrOtherAttachment
			}
			if err != nil {
				h.fail(w, r, err)
				return
			}
		}
		writeJSON(w, http.StatusCreated, row)
		return
	}
}

// inlineTypes are shown in the browser; everything else downloads. An SVG
// can carry script and links, so it is shown only under a policy that runs
// and loads nothing: the app draws one as an <img>, which never does, and one
// opened on its own is sandboxed with nothing allowed.
var inlineTypes = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/svg+xml": true,
}

const (
	fileCSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
	svgCSP  = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
)

func (h *handlers) DownloadAttachment(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, attachmentID api.AttachmentId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	notebookID, err := h.where(r, a, notebookID, "note_attachment", attachmentID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	row, err := h.sync.Attachment(r.Context(), a.User.ID, notebookID, attachmentID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	f, err := h.files.Open(row.Fields["storage_key"].(string))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	defer func() { _ = f.Close() }()
	mime, _ := row.Fields["mime"].(string)
	name, _ := row.Fields["filename"].(string)
	hdr := w.Header()
	// Served files are never trusted as pages, whatever they claim to be.
	if mime == "image/svg+xml" {
		hdr.Set("Content-Security-Policy", svgCSP)
	} else {
		hdr.Set("Content-Security-Policy", fileCSP)
	}
	askEachTime(w, attachmentID)
	disposition := "attachment"
	if inlineTypes[mime] {
		disposition = "inline"
		hdr.Set("Content-Type", mime)
	} else {
		hdr.Set("Content-Type", "application/octet-stream")
	}
	hdr.Set("Content-Disposition", mimelib.FormatMediaType(disposition, map[string]string{"filename": name}))
	http.ServeContent(w, r, "", time.Time{}, f)
}

// askEachTime has a browser keep a file and yet ask for it each time it is shown: whoever
// may see it now may not in an hour, when its note has moved. What an ID names never
// changes, so the answer to whoever has it is a short 304.
func askEachTime(w http.ResponseWriter, id string) {
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", `"`+id+`"`)
}

func cleanFilename(name string) string { return files.CleanName(name) }

// mediaType trusts the browser's type only if it is well formed, and
// otherwise sniffs the bytes.
func mediaType(declared string, head []byte) string { return files.MediaType(declared, head) }
