package httpapi

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// idempotencyKey is the request's, or "". It answers one that is too long itself.
func idempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := r.Header.Get("Idempotency-Key")
	if len(key) > 200 {
		writeError(w, http.StatusBadRequest, "invalid", "The Idempotency-Key is longer than 200 characters.")
		return "", false
	}
	return key, true
}

func (h *handlers) EditNoteText(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, noteID api.NoteId, _ api.EditNoteTextParams) {
	a := h.apiUser(w, r, true)
	if a == nil {
		return
	}
	var body api.NoteTextEdit
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, bodyLimit("note")))
	if err == nil && escapesNUL(raw) {
		writeError(w, http.StatusBadRequest, "invalid", nulMessage)
		return
	}
	if err != nil || json.Unmarshal(raw, &body) != nil {
		writeError(w, http.StatusBadRequest, "invalid", "The request body is not valid JSON for this endpoint.")
		return
	}
	key, ok := idempotencyKey(w, r)
	edit := syncer.TextEdit{Key: key, Append: value(body.Append), Find: value(body.Find), Replace: value(body.Replace), All: value(body.All)}
	if !ok || !h.spend(w, r, a.User.ID, len(raw)) {
		return
	}
	rec, err := h.sync.EditText(r.Context(), a.User.ID, notebookID, noteID, edit)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeRow(w, http.StatusOK, rec)
}

// value is what an optional field says, or its type's zero.
func value[T any](p *T) T {
	if p == nil {
		var none T
		return none
	}
	return *p
}

func (h *handlers) CreateNoteFromTemplate(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, templateID api.NoteTemplateId, _ api.CreateNoteFromTemplateParams) {
	a := h.apiUser(w, r, true)
	if a == nil {
		return
	}
	body, ok := rowBody(w, r, "note", false)
	if !ok || !h.spend(w, r, a.User.ID, fieldsSize(body)) {
		return
	}
	key, ok := idempotencyKey(w, r)
	if !ok {
		return
	}
	rec, made, err := h.sync.NoteFromTemplate(r.Context(), a.User.ID, notebookID, templateID, body, key)
	h.madeNote(w, r, rec, made, err)
}

func (h *handlers) DailyNote(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, day string) {
	a := h.apiUser(w, r, true)
	if a == nil {
		return
	}
	template := accounts.PreferencesOf(a.User).DailyTemplates[notebookID]
	rec, made, err := h.sync.DayNote(r.Context(), a.User.ID, notebookID, day, template)
	h.madeNote(w, r, rec, made, err)
}

func (h *handlers) madeNote(w http.ResponseWriter, r *http.Request, rec *syncer.Record, made bool, err error) {
	switch {
	case err != nil:
		h.fail(w, r, err)
	case made:
		writeRow(w, http.StatusCreated, rec)
	default:
		writeRow(w, http.StatusOK, rec)
	}
}
