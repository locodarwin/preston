package httpapi

// Preston's own export and import (syncer/exchange.go), as downloads and uploads.

import (
	"errors"
	"fmt"
	mimelib "mime"
	"net/http"
	"time"

	"github.com/locodarwin/preston/server/internal/exchange"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// maxExports is how many exports are written at once: each holds the texts of a notebook.
const maxExports = 2

// exportWait is how long an export waits for its turn, and exportStall how long the other
// side may take nothing of one before it is given up, so that nobody can hold a turn.
var exportWait, exportStall = 45 * time.Second, time.Minute

// exportTurn waits for a turn to export: one at a time for each person, and maxExports for
// all. It answers for itself when there is none.
func (h *handlers) exportTurn(w http.ResponseWriter, r *http.Request, userID string) (done func(), ok bool) {
	const often = 200 * time.Millisecond
	for began := time.Now(); ; {
		h.exportsMu.Lock()
		if !h.exporting[userID] {
			select {
			case h.exports <- struct{}{}:
				h.exporting[userID] = true
				h.exportsMu.Unlock()
				return func() {
					h.exportsMu.Lock()
					defer h.exportsMu.Unlock()
					delete(h.exporting, userID)
					<-h.exports
				}, true
			default:
			}
		}
		h.exportsMu.Unlock()
		if time.Since(began) > exportWait {
			w.Header().Set("Retry-After", "60")
			writeError(w, http.StatusServiceUnavailable, "unavailable", "Other exports are being made now. Try again in a minute.")
			return nil, false
		}
		select {
		case <-time.After(often):
		case <-r.Context().Done():
			return nil, false
		}
	}
}

// movingWriter gives each write its own time to be taken.
type movingWriter struct {
	http.ResponseWriter
	to *http.ResponseController
}

func (m movingWriter) Write(p []byte) (int, error) {
	_ = m.to.SetWriteDeadline(time.Now().Add(exportStall))
	return m.ResponseWriter.Write(p)
}

func (h *handlers) ExportNotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, params api.ExportNotebookParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	done, ok := h.exportTurn(w, r, a.User.ID)
	if !ok {
		return
	}
	defer done()
	of := syncer.ExportOf{Subnotebook: deref(params.Subnotebook), History: deref(params.History), Notes: deref(params.Note)}
	x, err := h.sync.Export(r.Context(), a.User.ID, notebookID, of)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	hdr := w.Header()
	hdr.Set("Content-Type", "application/zip")
	hdr.Set("Cache-Control", "no-store")
	hdr.Set("Content-Disposition", mimelib.FormatMediaType("attachment", map[string]string{
		"filename": fmt.Sprintf("%s %s.zip", x.Name, time.Now().Format(time.DateOnly))}))
	to := http.NewResponseController(w)
	z := syncer.NewZipSink(movingWriter{w, to})
	if err := x.Write(r.Context(), h.files, z); err != nil {
		if r.Context().Err() == nil {
			h.log.Error("write an export", "err", err)
		}
		// Half a zip is not to pass for a whole one: the browser says that it failed.
		panic(http.ErrAbortHandler)
	}
	if err := z.Close(); err != nil {
		panic(http.ErrAbortHandler)
	}
	// What is still held back goes out now, and the connection is as it was for the next.
	_ = to.SetWriteDeadline(time.Now().Add(exportStall))
	if err := to.Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		panic(http.ErrAbortHandler)
	}
	_ = to.SetWriteDeadline(time.Time{})
}

func deref[T any](p *T) T {
	if p == nil {
		var none T
		return none
	}
	return *p
}

func (h *handlers) StartImport(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.sync.CanImport(r.Context(), a.User.ID, notebookID); err != nil {
		h.fail(w, r, err)
		return
	}
	if !h.fileUploadLimit.Allow(a.User.ID) {
		w.Header().Set("Retry-After", "120")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many files uploaded. Try again later.")
		return
	}
	done, turn := h.uploadTurn(w, a.User.ID)
	if !turn {
		return
	}
	defer done()
	if err := h.files.Room(); err != nil {
		h.fail(w, r, err)
		return
	}
	// A notebook of a home's pictures may take longer to send than any one file.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(2 * time.Hour))
	r.Body = http.MaxBytesReader(w, r.Body, exchange.MaxImport+1<<20)
	reader, err := r.MultipartReader()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid", "Send the file as multipart/form-data in a field named file.")
		return
	}
	var into syncer.ImportInto
	for {
		part, err := reader.NextPart()
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid", "No file was sent.")
			return
		}
		switch part.FormName() {
		case "subnotebook":
			into.Subnotebook = formField(part)
		case "file":
			id, look, err := h.imports.Start(r.Context(), a.User.ID, notebookID, part, into)
			if err != nil {
				h.fail(w, r, err)
				return
			}
			writeJSON(w, http.StatusCreated, map[string]any{"id": id, "look": look})
			return
		}
	}
}

func intoOf(b api.ImportInto) syncer.ImportInto {
	return syncer.ImportInto{Subnotebook: deref(b.Subnotebook), Update: deref(b.Update), Mine: deref(b.Mine)}
}

func (h *handlers) LookAtImport(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, importID api.ImportId) {
	a := h.requireUser(w, r)
	var body api.ImportInto
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	look, err := h.imports.Look(r.Context(), a.User.ID, notebookID, importID, intoOf(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, look)
}

func (h *handlers) MakeImport(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, importID api.ImportId) {
	a := h.requireUser(w, r)
	var body api.ImportInto
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if err := h.files.Room(); err != nil {
		h.fail(w, r, err)
		return
	}
	did, err := h.imports.Make(r.Context(), a.User.ID, notebookID, importID, intoOf(body))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.MadeImport{Notes: did.Notes, First: &did.First, Here: did.Here})
}

func (h *handlers) UndoImport(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, importID api.ImportId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.imports.Undo(r.Context(), a.User.ID, notebookID, importID); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) DropImport(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, importID api.ImportId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.imports.Drop(r.Context(), a.User.ID, notebookID, importID); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
