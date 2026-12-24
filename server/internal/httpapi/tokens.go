package httpapi

import (
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/locodarwin/preston/server/internal/accounts"
	"github.com/locodarwin/preston/server/internal/httpapi/api"
	"github.com/locodarwin/preston/server/internal/syncer"
	"github.com/locodarwin/preston/server/internal/syncer/places"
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
	case "instance", "openapi.json", "mcp":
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
	if _, whole := a.Within(parts[1]); (!whole || a.Bot != nil) && slices.Contains(personal, parts[2]) {
		return "This API token reaches chosen places, or is a bot's, and neither has these."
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
	case collection == "daily-notes":
		if read || len(parts) != 4 {
			return closed
		}
		if !t.CanWrite {
			return readOnly
		}
		return ""
	case collection == "attachments": // the bytes, below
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

// personal are the collections of a person's own, or of the whole notebook, that no bot and
// no token for chosen places has. An export leaves out the same (syncer.personalRows).
var personal = []string{"dictionary-words", "saved-searches", "favorites", "notebook-themes", "members", "files-usage"}

var tokenSubpaths = map[string]bool{
	"notes/versions": true, "notes/attachments": true, "notes/text": true, "notes/duplicate": true, "note-templates/notes": true,
	"attachments/file": true, "files/versions": true, "file-versions/file": true,
	"files/check-out": true, "files/check-in": true,
}

func tokenJSON(t accounts.Token) api.ApiToken {
	out := api.ApiToken{Id: t.ID, Name: t.Name, CanWrite: t.CanWrite, CreatedAt: t.CreatedAt}
	out.AllNotebooks = t.AllNotebooks
	if !t.AllNotebooks {
		ids := append([]string{}, t.Notebooks...)
		out.NotebookIds = &ids
		parts := placesJSON(t.Places)
		out.Places = &parts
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

// reachOf is what a token or a bot is to reach: every notebook, or the notebooks and the
// places asked for.
func reachOf(everything bool, notebooks []string, in *api.AgentPlaces) accounts.Reach {
	out := accounts.Reach{Everything: everything, Notebooks: notebooks}
	for _, p := range value(in) {
		out.Add(p.NotebookId, places.Place{Kind: string(p.Place), Subnotebook: value(p.SubnotebookId)})
	}
	return out
}

func placesJSON(list []accounts.Place) api.AgentPlaces {
	out := make(api.AgentPlaces, len(list))
	for i, p := range list {
		out[i] = api.AgentPlace{NotebookId: p.NotebookID, Place: api.AgentPlacePlace(p.Kind)}
		if p.Subnotebook != "" {
			out[i].SubnotebookId = &p.Subnotebook
		}
	}
	return out
}

func (h *handlers) CreateApiToken(w http.ResponseWriter, r *http.Request) {
	a := h.requireUser(w, r)
	var body api.CreateApiTokenJSONRequestBody
	if a == nil || !h.requireRecentSignIn(w, r, a) || !h.decode(w, r, &body) {
		return
	}
	notebooks := slices.Clone(value(body.NotebookIds))
	if one := value(body.NotebookId); one != "" {
		notebooks = append(notebooks, one)
	}
	in := accounts.TokenInput{Name: body.Name, CanWrite: body.CanWrite, Reach: reachOf(value(body.AllNotebooks), notebooks, body.Places)}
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
	reach := reachOf(value(body.AllNotebooks), value(body.NotebookIds), body.Places)
	// Reaching more asks for a recent sign-in, as making a token does.
	if grows, err := h.acc.ReachGrows(r.Context(), a.User.ID, tokenID, reach); err != nil {
		h.fail(w, r, err)
		return
	} else if grows && !h.requireRecentSignIn(w, r, a) {
		return
	}
	t, err := h.acc.SetTokenReach(r.Context(), a.User.ID, tokenID, reach, clientOf(r))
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
