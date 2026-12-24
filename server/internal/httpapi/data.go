package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/httpapi/api"
)

// Deleting an account, and who and what a notebook holds beyond its rows.

func (h *handlers) DeleteAccount(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.DeleteAccountJSONBody
	if a == nil || !h.requireRecentSignIn(w, r, a) || !h.decode(w, r, &body) {
		return
	}
	if err := h.acc.DeleteAccount(r.Context(), a.User.ID, body.Email); err != nil {
		h.fail(w, r, err)
		return
	}
	h.clearSessionCookie(w)
	clearSiteCache(w)
	noContent(w)
}

func (h *handlers) GetDeletionPreview(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.DeletedSubnotebooks(r.Context(), a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	type subnotebook struct {
		SubnotebookID string `json:"subnotebookId"`
		NotebookID    string `json:"notebookId"`
		Name          string `json:"name"`
		PassesOn      bool   `json:"passesOn"`
	}
	out := struct {
		PrivateSubnotebooks []subnotebook `json:"privateSubnotebooks"`
		Unfiled             int           `json:"unfiled"`
	}{PrivateSubnotebooks: []subnotebook{}}
	for _, p := range list {
		if a.Reaches(p.NotebookID) {
			out.PrivateSubnotebooks = append(out.PrivateSubnotebooks, subnotebook(p))
		}
	}
	if out.Unfiled, err = h.acc.DeletedUnfiled(r.Context(), a.User.ID, a.Reaches); err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) ListNotebookPeople(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.PeopleWithin(r.Context(), a, notebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.NotebookPerson, len(list))
	for i, p := range list {
		out[i] = api.NotebookPerson{
			UserId: p.ID, Name: p.Name, Avatar: avatarPath(p.Avatar), Guest: p.Guest,
			Subnotebooks: append([]string{}, p.Subnotebooks...),
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) ListFormerMembers(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.FormerMembers(r.Context(), a.User.ID, notebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.FormerMember, len(list))
	for i, m := range list {
		out[i] = api.FormerMember{UserId: m.ID, Name: m.Name, Deleted: m.DeletedAt.Valid, Bot: m.BotOf.Valid}
		if m.BotOf.Valid {
			out[i].Deleted, out[i].Avatar = false, avatarPath(m.Avatar)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) GetThemeUse(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	counts, err := h.acc.ThemeUse(r.Context(), a.User.ID, notebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.ThemeUse{Counts: counts})
}
