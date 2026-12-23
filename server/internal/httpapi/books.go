package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
)

// Who is in a book, whose it is and whether it is private.

func (h *handlers) ListBookPeople(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.BookPeople(r.Context(), a.User.ID, libraryID, projectID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.BookPerson, len(list))
	for i, p := range list {
		out[i] = api.BookPerson{UserId: p.ID, Name: p.Name, Avatar: avatarPath(p.Avatar), Role: api.BookRole(p.Role), ThroughLibrary: p.ThroughLibrary}
		if p.Email != "" {
			out[i].Email = &p.Email
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) SetBookRole(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId, userID api.UserId) {
	a := h.requireUser(w, r)
	var body api.SetBookRoleJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if err := h.acc.SetBookRole(r.Context(), a.User.ID, libraryID, projectID, userID, authz.BookRole(body.Role)); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) LeaveBook(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId, userID api.UserId) {
	h.share(w, r, libraryID, projectID, userID, false)
}

func (h *handlers) HandOverBook(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	var body api.HandOverBookJSONBody
	// As for making someone a library's owner: an old session left
	// somewhere is not enough to give a book away.
	if a == nil || !h.decode(w, r, &body) || !h.requireRecentSignIn(w, r, a) {
		return
	}
	if err := h.sync.HandOver(r.Context(), a.User.ID, libraryID, projectID, body.UserId); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) PreviewPrivateBook(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.sync.WouldLose(r.Context(), a.User.ID, libraryID, projectID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.PrivateBookLoser, len(list))
	for i, l := range list {
		out[i] = api.PrivateBookLoser{UserId: l.UserID, Worked: l.Worked}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) SetBookPrivate(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	var body api.SetBookPrivateJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	var keep []string
	if body.Keep != nil {
		keep = *body.Keep
	}
	if err := h.sync.SetPrivate(r.Context(), a.User.ID, libraryID, projectID, body.Private, keep); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) ListBookActivity(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	events, err := h.sync.BookEvents(r.Context(), a.User.ID, libraryID, projectID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, events)
}

func (h *handlers) ListBookInvites(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	invites, err := h.acc.BookInvites(r.Context(), a.User.ID, libraryID, projectID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.Invite, len(invites))
	for i, inv := range invites {
		out[i] = inviteJSON(inv)
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) CreateBookInvite(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	var body api.CreateBookInviteJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if !h.inviteLimit.Allow(a.User.ID) {
		w.Header().Set("Retry-After", "1800")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many invitations sent. Try again later.")
		return
	}
	inv, err := h.acc.InviteToBook(r.Context(), a.User, libraryID, projectID, body.Email, authz.BookRole(body.Role))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if inv == nil {
		noContent(w)
		return
	}
	writeJSON(w, http.StatusCreated, inviteJSON(*inv))
}

func (h *handlers) GetPrivateBooksUse(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	books, bytes, err := h.sync.PrivateUse(r.Context(), a.User.ID, libraryID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.PrivateBooksUse{Books: books, Bytes: bytes})
}
