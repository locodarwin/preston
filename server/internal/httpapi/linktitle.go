package httpapi

import (
	"net/http"

	"github.com/locodarwin/preston/server/internal/httpapi/api"
)

// GetLinkTitle reads the title of the page a pasted link leads to, for those
// who turned that on in their settings. The app sends the address alone.
func (h *handlers) GetLinkTitle(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.LinkToRead
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	if !h.linkTitleLimit.Allow(a.User.ID) {
		w.Header().Set("Retry-After", "20")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many titles asked for. Try again later.")
		return
	}
	title, err := h.linkTitles.Title(r.Context(), body.Url)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "no_title", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, api.LinkTitle{Title: title})
}
