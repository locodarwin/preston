package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/authz"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// Who is in a subnotebook, whose it is, whether it is private and which notebook it
// is in.

func (h *handlers) ListSubnotebookPeople(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.SubnotebookPeople(r.Context(), a.User.ID, notebookID, subnotebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.SubnotebookPerson, len(list))
	for i, p := range list {
		out[i] = api.SubnotebookPerson{UserId: p.ID, Name: p.Name, Avatar: avatarPath(p.Avatar), Role: api.SubnotebookRole(p.Role), ThroughNotebook: p.ThroughNotebook}
		if p.Email != "" {
			out[i].Email = &p.Email
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) SetSubnotebookRole(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId, userID api.UserId) {
	a := h.requireUser(w, r)
	var body api.SetSubnotebookRoleJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if err := h.acc.SetSubnotebookRole(r.Context(), a.User.ID, notebookID, subnotebookID, userID, authz.SubnotebookRole(body.Role)); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) LeaveSubnotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId, userID api.UserId) {
	h.share(w, r, notebookID, subnotebookID, userID, false)
}

func (h *handlers) HandOverSubnotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	var body api.HandOverSubnotebookJSONBody
	// As for making someone a notebook's owner: an old session left
	// somewhere is not enough to give a subnotebook away.
	if a == nil || !h.decode(w, r, &body) || !h.requireRecentSignIn(w, r, a) {
		return
	}
	if err := h.sync.HandOver(r.Context(), a.User.ID, notebookID, subnotebookID, body.UserId); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) PreviewPrivateSubnotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.sync.WouldLose(r.Context(), a.User.ID, notebookID, subnotebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := make([]api.PrivateSubnotebookLoser, len(list))
	for i, l := range list {
		out[i] = api.PrivateSubnotebookLoser{UserId: l.UserID, Worked: l.Worked}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) SetSubnotebookPrivate(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	var body api.SetSubnotebookPrivateJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	var keep []string
	if body.Keep != nil {
		keep = *body.Keep
	}
	if err := h.sync.SetPrivate(r.Context(), a.User.ID, notebookID, subnotebookID, body.Private, keep); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}

func (h *handlers) ListSubnotebookActivity(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	events, err := h.sync.SubnotebookEvents(r.Context(), a.User.ID, notebookID, subnotebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, events)
}

func (h *handlers) ListSubnotebookInvites(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	invites, err := h.acc.SubnotebookInvites(r.Context(), a.User.ID, notebookID, subnotebookID)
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

func (h *handlers) CreateSubnotebookInvite(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	var body api.CreateSubnotebookInviteJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if !h.inviteLimit.Allow(a.User.ID) {
		w.Header().Set("Retry-After", "1800")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many invitations sent. Try again later.")
		return
	}
	inv, err := h.acc.InviteToSubnotebook(r.Context(), a.User, notebookID, subnotebookID, body.Email, authz.SubnotebookRole(body.Role))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if inv == nil {
		noContent(w)
		return
	}
	writeJSON(w, http.StatusCreated, invitedJSON(*inv))
}

func (h *handlers) GetPrivateSubnotebooksUse(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	subnotebooks, bytes, err := h.sync.PrivateUse(r.Context(), a.User.ID, notebookID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, api.PrivateSubnotebooksUse{Subnotebooks: subnotebooks, Bytes: bytes})
}

func (h *handlers) MoveSubnotebook(w http.ResponseWriter, r *http.Request, notebookID api.NotebookId, subnotebookID api.SubnotebookId) {
	a := h.requireUser(w, r)
	var body api.MoveSubnotebookJSONBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if err := h.sync.MoveSubnotebook(r.Context(), a.User.ID, notebookID, subnotebookID, syncer.SubnotebookMove{NotebookID: body.NotebookId, Private: body.Private}); err != nil {
		h.fail(w, r, err)
		return
	}
	noContent(w)
}
