// Package speechtest is a small stand-in for a server that turns speech into text, for tests.
package speechtest

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// Server is the stand-in. Its address is URL + "/v1".
type Server struct {
	*httptest.Server
	mu    sync.Mutex
	keys  []string
	says  string
	fails int
	// heard is each sound that came, as its file name, a space and its bytes.
	heard []string
}

// New starts one, which ends with the test. It hears "ready" until Say says otherwise.
func New(t *testing.T) *Server {
	t.Helper()
	s := &Server{says: "ready"}
	s.Server = httptest.NewServer(s)
	t.Cleanup(s.Close)
	return s
}

// Address is where its API begins.
func (s *Server) Address() string { return s.URL + "/v1" }

// Say sets what it hears in any sound from now on.
func (s *Server) Say(text string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.says = text
}

// Fail has it answer everything with a status from now on; 0 ends that.
func (s *Server) Fail(status int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fails = status
}

// Keys are the keys that came with it.
func (s *Server) Keys() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.keys...)
}

// Heard is every sound it was sent since the last time this was asked.
func (s *Server) Heard() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.heard
	s.heard = nil
	return out
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/audio/transcriptions" {
		http.NotFound(w, r)
		return
	}
	f, h, err := r.FormFile("file")
	if err != nil || r.ContentLength <= 0 || r.FormValue("model") == "" {
		http.Error(w, "{}", http.StatusBadRequest)
		return
	}
	raw, _ := io.ReadAll(f)
	s.mu.Lock()
	s.heard = append(s.heard, h.Filename+" "+string(raw))
	s.keys = append(s.keys, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	says, fails := s.says, s.fails
	s.mu.Unlock()
	if fails != 0 {
		// Some say back what they were sent.
		w.WriteHeader(fails)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"message": "out of order: " + string(raw)}})
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]string{"text": says})
}
