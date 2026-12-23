package httpapi

import (
	"errors"
	"net/http"

	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

const (
	// maxDraftBody holds the list of a draft of the most sections, each with
	// a synopsis; its texts come apart.
	maxDraftBody = 8 << 20
)

func (h *handlers) CreateDraft(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.apiUser(w, r, true)
	var body api.NewDraft
	if a == nil || !h.decodeLimit(w, r, &body, maxDraftBody) {
		return
	}
	if body.User != nil && *body.User != a.User.ID {
		writeError(w, http.StatusConflict, "other_user", "This draft was made by someone else signed in on this device.")
		return
	}
	n := syncer.NewDraft{ProjectID: projectID, Name: body.Name, Spend: h.copying(a.User.ID)}
	if body.Id != nil {
		if *body.Id == "" {
			writeFieldError(w, "id", "id must be an ID of letters, digits and dashes.")
			return
		}
		n.ID = *body.Id
	}
	if body.Note != nil {
		n.Note = *body.Note
	}
	if body.MadeAt != nil {
		n.MadeAt = *body.MadeAt
	}
	if body.Book != nil {
		n.Book = &syncer.DraftBook{Title: body.Book.Title, Subtitle: body.Book.Subtitle, Author: body.Book.Author}
	}
	size := 0
	if body.Sections != nil {
		n.Sections = make([]syncer.DraftSection, len(*body.Sections))
		for i, x := range *body.Sections {
			n.Sections[i] = syncer.DraftSection{ID: x.Id, Kind: x.Kind, Role: x.Role, Title: x.Title, Synopsis: x.Synopsis,
				Numbered: x.Numbered, Included: x.Included, SortKey: x.SortKey, Hash: x.Hash}
			if x.ParentId != nil {
				n.Sections[i].ParentID = *x.ParentId
			}
			size += 200 + len(x.Title) + len(x.Synopsis)
		}
	}
	if !h.spend(w, r, a.User.ID, size) {
		return
	}
	rec, made, err := h.sync.MakeDraft(r.Context(), a.User.ID, libraryID, n)
	var missing *syncer.TextsMissing
	if errors.As(err, &missing) {
		writeJSON(w, http.StatusConflict, api.DraftRefused{Error: syncer.TextsMissingCode, Message: missing.Error(), Missing: &missing.Hashes})
		return
	}
	if err != nil {
		h.failLater(w, r, err)
		return
	}
	status := http.StatusOK
	if made {
		status = http.StatusCreated
	}
	writeRow(w, status, rec)
}

func (h *handlers) CreateDraftTexts(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.apiUser(w, r, true)
	var body api.CreateDraftTextsJSONBody
	if a == nil || !h.decodeLimit(w, r, &body, maxTextBody) {
		return
	}
	if len(body.Texts) == 0 || len(body.Texts) > 500 {
		writeFieldError(w, "texts", "Send from 1 to 500 texts at a time.")
		return
	}
	size := 0
	texts := make([]syncer.DraftText, len(body.Texts))
	for i, t := range body.Texts {
		texts[i] = syncer.DraftText{Hash: t.Hash, Text: t.Text}
		size += len(t.Hash) + len(t.Text)
	}
	if !h.spend(w, r, a.User.ID, size) {
		return
	}
	if err := h.sync.AddDraftTexts(r.Context(), a.User.ID, libraryID, projectID, texts); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) ListDraftSections(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, draftID api.DraftId) {
	a := h.apiUser(w, r, false)
	if a == nil {
		return
	}
	sections, err := h.sync.DraftSections(r.Context(), a.User.ID, libraryID, draftID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.DraftSection, len(sections))
	for i, x := range sections {
		out[i] = api.DraftSection{Id: x.ID, Kind: x.Kind, Role: x.Role, Title: x.Title, Synopsis: x.Synopsis,
			Numbered: x.Numbered, Included: x.Included, SortKey: x.SortKey, Hash: x.Hash, Words: x.Words}
		if x.Trashed {
			out[i].Trashed = &x.Trashed
		}
		if x.ParentID != "" {
			out[i].ParentId = &x.ParentID
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) ListDraftTexts(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, draftID api.DraftId, params api.ListDraftTextsParams) {
	a := h.apiUser(w, r, false)
	if a == nil {
		return
	}
	var hashes []string
	if params.Hash != nil {
		hashes = *params.Hash
	}
	if len(hashes) > syncer.MaxTextsAsked {
		writeFieldError(w, "hash", "Ask for %d texts at most at a time, or for all of them.", syncer.MaxTextsAsked)
		return
	}
	texts, err := h.sync.DraftTexts(r.Context(), a.User.ID, libraryID, draftID, hashes)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.DraftText, len(texts))
	for i, t := range texts {
		out[i] = api.DraftText{Hash: t.Hash, Text: t.Text}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) RestoreDraft(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, draftID api.DraftId) {
	a := h.apiUser(w, r, true)
	var body api.RestoreDraftJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	before := ""
	if body.Id != nil {
		if before = *body.Id; before == "" {
			writeFieldError(w, "id", "id must be an ID of letters, digits and dashes.")
			return
		}
	}
	rec, err := h.sync.RestoreDraft(r.Context(), a.User.ID, libraryID, draftID, before, h.copying(a.User.ID))
	if err != nil {
		h.failLater(w, r, err)
		return
	}
	writeRow(w, http.StatusOK, rec)
}
