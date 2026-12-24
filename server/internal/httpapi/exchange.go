package httpapi

// Preston's own export and import (syncer/exchange.go), as downloads and uploads.

import (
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

func (h *handlers) ExportNotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, params api.ExportNotebookParams) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	select {
	case h.exports <- struct{}{}:
		defer func() { <-h.exports }()
	case <-r.Context().Done():
		return
	}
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
	z := syncer.NewZipSink(w)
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
