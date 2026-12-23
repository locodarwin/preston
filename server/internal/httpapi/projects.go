package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Who is in a project, whose it is, whether it is private and which library it
// is in.

func (h *handlers) ListProjectPeople(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.ProjectPeople(r.Context(), a.User.ID, libraryID, projectID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.ProjectPerson, len(list))
	for i, p := range list {
		out[i] = api.ProjectPerson{UserId: p.ID, Name: p.Name, Avatar: avatarPath(p.Avatar), Role: api.ProjectRole(p.Role), ThroughLibrary: p.ThroughLibrary}
		if p.Email != "" {
			out[i].Email = &p.Email
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) SetProjectRole(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId, userID api.UserId) {
	a := h.requireUser(w, r)
	var body api.SetProjectRoleJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if err := h.acc.SetProjectRole(r.Context(), a.User.ID, libraryID, projectID, userID, authz.ProjectRole(body.Role)); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) LeaveProject(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId, userID api.UserId) {
	h.share(w, r, libraryID, projectID, userID, false)
}

func (h *handlers) HandOverProject(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	var body api.HandOverProjectJSONBody
	// As for making someone a library's owner: an old session left
	// somewhere is not enough to give a project away.
	if a == nil || !h.decode(w, r, &body) || !h.requireRecentSignIn(w, r, a) {
		return
	}
	if err := h.sync.HandOver(r.Context(), a.User.ID, libraryID, projectID, body.UserId); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) PreviewPrivateProject(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.sync.WouldLose(r.Context(), a.User.ID, libraryID, projectID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.PrivateProjectLoser, len(list))
	for i, l := range list {
		out[i] = api.PrivateProjectLoser{UserId: l.UserID, Worked: l.Worked}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) SetProjectPrivate(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	var body api.SetProjectPrivateJSONBody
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

func (h *handlers) ListProjectActivity(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	events, err := h.sync.ProjectEvents(r.Context(), a.User.ID, libraryID, projectID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, events)
}

func (h *handlers) ListProjectInvites(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	invites, err := h.acc.ProjectInvites(r.Context(), a.User.ID, libraryID, projectID)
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

func (h *handlers) CreateProjectInvite(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	var body api.CreateProjectInviteJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if !h.inviteLimit.Allow(a.User.ID) {
		w.Header().Set("Retry-After", "1800")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many invitations sent. Try again later.")
		return
	}
	inv, err := h.acc.InviteToProject(r.Context(), a.User, libraryID, projectID, body.Email, authz.ProjectRole(body.Role))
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

func (h *handlers) GetPrivateProjectsUse(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	projects, bytes, err := h.sync.PrivateUse(r.Context(), a.User.ID, libraryID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.PrivateProjectsUse{Projects: projects, Bytes: bytes})
}

func (h *handlers) MoveProject(w http.ResponseWriter, r *http.Request, libraryID api.LibraryId, projectID api.ProjectId) {
	a := h.requireUser(w, r)
	var body api.MoveProjectJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if err := h.sync.MoveProject(r.Context(), a.User.ID, libraryID, projectID, syncer.ProjectMove{LibraryID: body.LibraryId, Private: body.Private}); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}
