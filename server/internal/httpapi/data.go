package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/httpapi/api"
)

// Deleting an account, and who and what a library holds beyond its rows.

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
	list, err := h.acc.DeletedProjects(r.Context(), a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	type project struct {
		ProjectID string `json:"projectId"`
		LibraryID string `json:"libraryId"`
		Name      string `json:"name"`
		PassesOn  bool   `json:"passesOn"`
	}
	out := struct {
		PrivateProjects []project `json:"privateProjects"`
		Unfiled         int       `json:"unfiled"`
	}{PrivateProjects: []project{}}
	for _, p := range list {
		if a.Reaches(p.LibraryID) {
			out.PrivateProjects = append(out.PrivateProjects, project(p))
		}
	}
	if out.Unfiled, err = h.acc.DeletedUnfiled(r.Context(), a.User.ID, a.Reaches); err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) ListLibraryPeople(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.People(r.Context(), a.User.ID, libraryID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.LibraryPerson, len(list))
	for i, p := range list {
		out[i] = api.LibraryPerson{
			UserId: p.ID, Name: p.Name, Avatar: avatarPath(p.Avatar), Guest: p.Guest,
			Projects: append([]string{}, p.Projects...),
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) ListFormerMembers(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.FormerMembers(r.Context(), a.User.ID, libraryID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.FormerMember, len(list))
	for i, m := range list {
		out[i] = api.FormerMember{UserId: m.ID, Name: m.Name, Deleted: m.DeletedAt.Valid}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) GetThemeUse(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	counts, err := h.acc.ThemeUse(r.Context(), a.User.ID, libraryID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.ThemeUse{Counts: counts})
}
