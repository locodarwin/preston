package httpapi

import (
	"net/http"
	"strings"

	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
)

// The private address each person can email notes to. None of it is open to an API token.

func (h *handlers) GetEmailIn(w http.ResponseWriter, r *http.Request) {
	if a := h.requireUser(w, r); a != nil {
		h.writeEmailIn(w, r, a.User.ID)
	}
}

func (h *handlers) writeEmailIn(w http.ResponseWriter, r *http.Request, userID string) {
	in, err := h.acc.EmailIn(r.Context(), userID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	out := api.EmailIn{Available: h.mailbox != nil, On: in.On, OwnEmail: in.Own, Senders: in.Senders, Recent: make([]api.EmailedIn, len(in.Recent))}
	if in.Token != "" && h.mailbox != nil {
		address := strings.Replace(h.mailboxAddress, "{token}", in.Token, 1)
		out.Address = &address
	}
	if in.Problem != "" {
		out.Problem = &in.Problem
	}
	for i, m := range in.Recent {
		out.Recent[i] = api.EmailedIn{Id: m.ID, From: m.FromAddress, Subject: m.Subject, Outcome: api.EmailedInOutcome(m.Outcome), At: m.ReceivedAt}
		if m.NoteID.Valid {
			out.Recent[i].NoteId = &m.NoteID.String
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handlers) MakeEmailIn(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if h.mailbox == nil {
		h.fail(w, r, apperr.New(apperr.Unavailable, "This server has no mailbox to email notes to."))
		return
	}
	// Each one made sends an email.
	if !h.emailLimit.Allow("email in " + a.User.ID) {
		w.Header().Set("Retry-After", "720")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "That is a lot of new addresses. Try again later.")
		return
	}
	if err := h.acc.NewEmailIn(r.Context(), a.User.ID, clientOf(r)); err != nil {
		h.fail(w, r, err)
		return
	}
	h.writeEmailIn(w, r, a.User.ID)
}

func (h *handlers) SetEmailInSenders(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.SetEmailInSendersJSONRequestBody
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	// More people who can add to the notes, so it asks for a recent sign-in.
	if grows, err := h.acc.EmailSendersAdded(r.Context(), a.User.ID, body.Senders); err != nil {
		h.fail(w, r, err)
		return
	} else if grows && !h.requireRecentSignIn(w, r, a) {
		return
	}
	if err := h.acc.SetEmailSenders(r.Context(), a.User.ID, body.Senders, clientOf(r)); err != nil {
		h.fail(w, r, err)
		return
	}
	h.writeEmailIn(w, r, a.User.ID)
}

func (h *handlers) EndEmailIn(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.EndEmailIn(r.Context(), a.User.ID, clientOf(r)); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
