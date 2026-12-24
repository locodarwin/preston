package httpapi

import (
	"net/http"
	"strings"
	"sync"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
)

// bearerToken reads the token from an Authorization header.
func bearerToken(r *http.Request) (string, bool) {
	scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return "", false
	}
	return strings.TrimSpace(token), true
}

var restCollections = sync.OnceValue(func() map[string]bool {
	out := map[string]bool{}
	for _, e := range syncer.Describe() {
		out[e.Collection] = true
	}
	return out
})

// tokenRefuses says why an API token may not make this request, or "" if it may.
// It is a list of what is open, so a new endpoint stays closed until someone adds it
// here: a token is for the work itself, and never for signing in, sessions, passkeys,
// other tokens, deleting an account or instance admin.
func tokenRefuses(method, path string, a *accounts.Authenticated) string {
	t := a.Token
	read := method == http.MethodGet || method == http.MethodHead
	const closed = "An API token cannot do this. It needs you, signed in."
	const readOnly = "This API token is read only."
	rest, ok := strings.CutPrefix(path, "/api/v1/")
	if !ok {
		return closed
	}
	parts := strings.Split(rest, "/")
	switch parts[0] {
	case "instance", "openapi.json":
		return ""
	case "me":
		if rest == "me" && read {
			return ""
		}
		return closed
	case "notebooks":
		if len(parts) == 1 {
			if read {
				return ""
			}
			return closed
		}
	default:
		return closed
	}
	if !a.Reaches(parts[1]) {
		return "This API token does not reach that notebook."
	}
	if len(parts) == 2 {
		if read {
			return ""
		}
		return closed
	}
	switch collection := parts[2]; {
	case collection == "people" || collection == "members" || collection == "trash":
		if read && len(parts) == 3 {
			return ""
		}
		return closed
	case collection == "file-uploads" || collection == "file-saves" || collection == "files-usage":
		// Files: uploads and Save to Files with a token that can write,
		// the room left with any.
		if len(parts) != 3 {
			return closed
		}
		if !read && !t.CanWrite {
			return readOnly
		}
		return ""
	case collection == "export":
		if !read || len(parts) != 3 {
			return closed
		}
		return ""
	case collection == "tags":
		if !read || len(parts) != 3 {
			return closed
		}
		return ""
	case collection == "note-moves" || collection == "tag-changes":
		if read || len(parts) != 3 {
			return closed
		}
		if !t.CanWrite {
			return readOnly
		}
		return ""
	case !restCollections()[collection]:
		return closed
	}
	// A row, or one of the few things named under a row: what else hangs off
	// one, such as a subnotebook's guests, is not the work itself.
	naming := len(parts) == 6 && parts[2]+"/"+parts[4] == "notes/versions" && method == http.MethodPatch
	if len(parts) == 5 && !tokenSubpaths[parts[2]+"/"+parts[4]] || len(parts) > 5 && !naming {
		return closed
	}
	if !read && !t.CanWrite {
		return readOnly
	}
	return ""
}

var tokenSubpaths = map[string]bool{
	"notes/versions": true, "notes/attachments": true,
	"attachments/file": true, "files/versions": true, "file-versions/file": true,
	"files/check-out": true, "files/check-in": true,
}

func tokenJSON(t accounts.Token) api.ApiToken {
	out := api.ApiToken{Id: t.ID, Name: t.Name, CanWrite: t.CanWrite, CreatedAt: t.CreatedAt}
	if !t.AllNotebooks {
		ids := append([]string{}, t.Notebooks...)
		out.NotebookIds = &ids
		if len(ids) == 1 {
			out.NotebookId = &ids[0]
		}
	}
	if t.ExpiresAt.Valid {
		out.ExpiresAt = &t.ExpiresAt.Time
	}
	if t.LastUsedAt.Valid {
		out.LastUsedAt = &t.LastUsedAt.Time
	}
	return out
}

func tokensJSON(list []accounts.Token) []api.ApiToken {
	out := make([]api.ApiToken, len(list))
	for i, t := range list {
		out[i] = tokenJSON(t)
	}
	return out
}

func (h *handlers) ListApiTokens(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	list, err := h.acc.Tokens(r.Context(), a.User.ID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, tokensJSON(list))
}

// reachOf is the notebooks a new token is to reach, from the old field
// and the new; nil for all.
func reachOf(one *string, many *[]string) []string {
	var out []string
	if many != nil {
		out = append(out, *many...)
	}
	if one != nil && *one != "" {
		out = append(out, *one)
	}
	return out
}

func (h *handlers) CreateApiToken(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.CreateApiTokenJSONRequestBody
	if a == nil || !h.requireRecentSignIn(w, r, a) || !h.decode(w, r, &body) {
		return
	}
	in := accounts.TokenInput{Name: body.Name, CanWrite: body.CanWrite, Notebooks: reachOf(body.NotebookId, body.NotebookIds)}
	if body.ExpiresInDays != nil {
		in.ExpiresInDays = *body.ExpiresInDays
		if in.ExpiresInDays < 1 {
			writeError(w, http.StatusBadRequest, "invalid", "A token lasts at least a day.")
			return
		}
	}
	t, secret, err := h.acc.CreateToken(r.Context(), a.User.ID, in, clientOf(r))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, api.NewApiToken{Token: tokenJSON(t), Secret: secret})
}

func (h *handlers) SetApiTokenReach(w http.ResponseWriter, r *http.Request, tokenID string) {
	a := h.requireUser(w, r)
	var body api.TokenReach
	if a == nil || !h.decode(w, r, &body) {
		return
	}
	// Reaching more asks for a recent sign-in, as making a token does.
	if grows, err := h.acc.ReachGrows(r.Context(), a.User.ID, tokenID, body.NotebookIds); err != nil {
		h.fail(w, r, err)
		return
	} else if grows && !h.requireRecentSignIn(w, r, a) {
		return
	}
	t, err := h.acc.SetTokenReach(r.Context(), a.User.ID, tokenID, body.NotebookIds, clientOf(r))
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, tokenJSON(t))
}

func (h *handlers) RevokeApiToken(w http.ResponseWriter, r *http.Request, tokenID string) {
	a := h.requireUser(w, r)
	if a == nil {
		return
	}
	if err := h.acc.RevokeToken(r.Context(), a.User.ID, tokenID, clientOf(r)); err != nil {
		h.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
