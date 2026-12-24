package httpapi

import (
	"bufio"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"runtime/debug"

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
	a := authOf(r)
	if a == nil || a.Token == nil || !sent {
		w.Header().Set("WWW-Authenticate", `Bearer realm="Preston"`)
		writeError(w, http.StatusUnauthorized, "unauthenticated", "Send an API token, as Authorization: Bearer <token>.")
		return
	}
	if !h.apiReads.Allow(a.User.ID) {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many requests. Wait a minute and try again.")
		return
	}
	body := bufio.NewReader(http.MaxBytesReader(w, r.Body, mcpBody))
	if one, err := single(body); err != nil || !one {
		writeError(w, http.StatusBadRequest, "invalid", "Send one message at a time, as a JSON object. Preston takes no batches.")
		return
	}
	r.Body = io.NopCloser(body)
	s := mcptools.Server(mcptools.Options{
		Server: "http://preston.invalid", Token: secret, Run: r.Header.Get("Preston-Run"),
		HTTP: &http.Client{Transport: within{h.inside, h.log}},
	})
	mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return s }, &mcp.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, MaxRequestBodyBytes: mcpBody,
		// Against a website that gives this address a name of its own; one can't add
		// the token, and a proxy on the same computer comes in just this way.
		DisableLocalhostProtection: true,
	}).ServeHTTP(w, r)
}

// single is whether what comes is one message, and not a list of them: a small list can ask
// for an answer thousands of times its size. It leaves the message unread.
func single(body *bufio.Reader) (bool, error) {
	for {
		c, err := body.ReadByte()
		if err != nil {
			return false, err
		}
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			continue
		}
		return c == '{', body.UnreadByte()
	}
}

// noStream says that the endpoint never speaks first and has no session to end.
func noStream(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Allow", http.MethodPost)
	writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only POST.")
}

// within answers requests in this process.
type within struct {
	h   http.Handler
	log *slog.Logger
}

func (t within) RoundTrip(r *http.Request) (resp *http.Response, err error) {
	// The library runs the tools in goroutines of its own, out of reach of recoverPanics.
	defer func() {
		if v := recover(); v != nil {
			t.log.Error("handler panic", "panic", v, "path", r.URL.Path, "stack", string(debug.Stack()))
			rec := httptest.NewRecorder()
			writeError(rec, http.StatusInternalServerError, "internal", "Something went wrong on the server.")
			resp, err = rec.Result(), nil
		}
	}()
	in := r.Clone(r.Context())
	if in.Body == nil {
		in.Body = http.NoBody
	}
	in.RequestURI = r.URL.RequestURI()
	rec := httptest.NewRecorder()
	t.h.ServeHTTP(rec, in)
	return rec.Result(), nil
}
