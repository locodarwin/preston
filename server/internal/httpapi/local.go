package httpapi

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/locodarwin/preston/server/internal/httpapi/api"
)

// localClosed lists what makes no sense for one person with nobody else, no email
// and no way to sign in again: refusing it is the rule, and hiding it is only
// manners. Reading a notebook's people stays, since the app reads its own name there.
// API tokens stay open, for a script on this computer.
var localClosed = regexp.MustCompile(`^/api/v1/(` +
	`auth/(magic-link|app-code|setup|passkey|desktop|email|sign-out|second-step|oidc)` +
	`|me/(email|passkeys|delete|deletion|sessions|second-step|settings/notifications/test-email)` +
	`|invites` +
	`|admin` +
	`|notebooks/[^/]+/invites` +
	`|notebooks/[^/]+/subnotebooks/[^/]+/(guests|owner|private|invites)` +
	`|notebooks/[^/]+/private-subnotebooks` +
	`)(/|$)`)

// localOnly guards the desktop app's mode. It answers only to its own address, so
// that a website cannot reach it through the person's browser under a name of its
// own (DNS rebinding), and closes what doesn't belong. Its health check proves it
// knows the key, so that the app never gives the key to something else that has
// taken the port.
func localOnly(next http.Handler, origin, key string) http.Handler {
	own := ""
	if u, err := url.Parse(origin); err == nil {
		own = u.Host
	}
	sum := sha256.Sum256([]byte(key))
	proof := base64.RawURLEncoding.EncodeToString(sum[:])
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(r.Host, own) {
			writeError(w, http.StatusForbidden, "forbidden", "This is only for the Preston app on this computer.")
			return
		}
		if r.URL.Path == "/healthz" {
			w.Header().Set("X-Preston-Local-Proof", proof)
		}
		if localClosed.MatchString(r.URL.Path) {
			writeError(w, http.StatusForbidden, "forbidden", "This isn't available when Preston keeps your work on this computer.")
			return
		}
		// Changing who is in a notebook or a subnotebook: there is nobody else to change.
		if strings.HasPrefix(r.URL.Path, "/api/v1/notebooks/") && (strings.Contains(r.URL.Path, "/members") || strings.Contains(r.URL.Path, "/people")) && r.Method != http.MethodGet {
			writeError(w, http.StatusForbidden, "forbidden", "This isn't available when Preston keeps your work on this computer.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// SignInLocal signs in the desktop app's window, with the key it started the
// server with. The key works once: the window then holds a session in its cookie,
// which nothing else on the computer has.
func (h *handlers) SignInLocal(w http.ResponseWriter, r *http.Request, params api.SignInLocalParams) {
	if !h.local {
		writeError(w, http.StatusNotFound, "not_found", "No such endpoint.")
		return
	}
	key := h.localKey.Load()
	if key == nil || subtle.ConstantTimeCompare([]byte(*key), []byte(params.Key)) != 1 || !h.localKey.CompareAndSwap(key, nil) {
		writeError(w, http.StatusForbidden, "forbidden", "That key is not valid.")
		return
	}
	in, err := h.acc.SignInLocal(r.Context(), clientOf(r))
	if err != nil {
		// Nobody was signed in with it, so it is still good: with a full disk
		// the window would otherwise be shut out until the app starts again.
		h.localKey.Store(key)
		h.fail(w, r, err)
		return
	}
	h.setSessionCookie(w, in.SessionToken)
	h.setDeviceCookie(w, in.DeviceToken)
	http.Redirect(w, r, "/", http.StatusSeeOther)
}
