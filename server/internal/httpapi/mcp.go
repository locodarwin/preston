package httpapi

import (
	"net/http"
	"net/http/httptest"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/locodarwin/preston/server/internal/mcptools"
)

const mcpPath = "/api/v1/mcp"

// mcpBody is the most one message to the endpoint may be: a note's text at its longest,
// with room around it.
const mcpBody = 8 << 20

// Mcp serves Preston's tools to an agent (package mcptools). No session is kept: each
// message is answered by a server made for it, whose tools ask this API with the agent's
// own token.
func (h *handlers) Mcp(w http.ResponseWriter, r *http.Request) {
	secret, sent := bearerToken(r)
	if a := authOf(r); a == nil || a.Token == nil || !sent {
		w.Header().Set("WWW-Authenticate", `Bearer realm="Preston"`)
		writeError(w, http.StatusUnauthorized, "unauthenticated", "Send an API token, as Authorization: Bearer <token>.")
		return
	}
	s := mcptools.Server(mcptools.Options{
		Server: "http://preston.invalid", Token: secret, Run: r.Header.Get("Preston-Run"),
		HTTP: &http.Client{Transport: within{h.inside}},
	})
	mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return s }, &mcp.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, MaxRequestBodyBytes: mcpBody,
		// Against a website that gives this address a name of its own; one can't add
		// the token, and a proxy on the same computer comes in just this way.
		DisableLocalhostProtection: true,
	}).ServeHTTP(w, r)
}

// noStream says that the endpoint never speaks first and has no session to end.
func noStream(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Allow", http.MethodPost)
	writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only POST.")
}

// within answers requests in this process.
type within struct{ h http.Handler }

func (t within) RoundTrip(r *http.Request) (*http.Response, error) {
	in := r.Clone(r.Context())
	if in.Body == nil {
		in.Body = http.NoBody
	}
	in.RequestURI = r.URL.RequestURI()
	rec := httptest.NewRecorder()
	t.h.ServeHTTP(rec, in)
	return rec.Result(), nil
}
