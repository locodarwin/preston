// Package llmtest is a small stand-in for a language model's server, for tests. What a text
// means, to it, is which of a few groups of words it has words of.
package llmtest

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// Message is one that a model was sent.
type Message struct{ Role, Content string }

// Server is the stand-in. Its address is URL + "/v1".
type Server struct {
	*httptest.Server
	mu sync.Mutex
	// asked is every body that came, as it came.
	asked []string
	keys  []string
	reply func([]Message) string
	fails int
	// heard is each sound that came, as its file name, a space and its bytes.
	heard []string
}

// New starts one, which ends with the test. It answers "ready" until Reply says otherwise.
func New(t *testing.T) *Server {
	t.Helper()
	s := &Server{reply: func([]Message) string { return "ready" }}
	s.Server = httptest.NewServer(s)
	t.Cleanup(s.Close)
	return s
}

// Address is where its API begins.
func (s *Server) Address() string { return s.URL + "/v1" }

// Reply sets what it answers from now on.
func (s *Server) Reply(reply func([]Message) string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reply = reply
}

// Fail has it answer everything with a status from now on; 0 ends that.
func (s *Server) Fail(status int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fails = status
}

// Sent is everything it was sent since the last time this was asked.
func (s *Server) Sent() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.asked
	s.asked = nil
	return out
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

// hear answers a sound with what Reply says, as for a message with its bytes.
func (s *Server) hear(w http.ResponseWriter, r *http.Request) {
	f, h, err := r.FormFile("file")
	if err != nil || r.ContentLength <= 0 || r.FormValue("model") == "" {
		http.Error(w, "{}", http.StatusBadRequest)
		return
	}
	raw, _ := io.ReadAll(f)
	s.mu.Lock()
	s.heard = append(s.heard, h.Filename+" "+string(raw))
	s.keys = append(s.keys, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	reply, fails := s.reply, s.fails
	s.mu.Unlock()
	if fails != 0 {
		w.WriteHeader(fails)
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]string{"text": reply([]Message{{Content: string(raw)}})})
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/v1/audio/transcriptions" {
		s.hear(w, r)
		return
	}
	var body struct {
		Messages []Message
		Input    []string
	}
	raw := new(strings.Builder)
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<24)).Decode(&body); err != nil {
		http.Error(w, "{}", http.StatusBadRequest)
		return
	}
	for _, m := range body.Messages {
		raw.WriteString(m.Content + "\n")
	}
	raw.WriteString(strings.Join(body.Input, "\n"))
	s.mu.Lock()
	s.asked = append(s.asked, raw.String())
	s.keys = append(s.keys, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	reply, fails := s.reply, s.fails
	s.mu.Unlock()
	if fails != 0 {
		// Some say back what they were sent.
		said, _ := json.Marshal("out of order: " + raw.String())
		w.WriteHeader(fails)
		_, _ = w.Write([]byte(`{"error":{"message":` + string(said) + `}}`))
		return
	}
	switch r.URL.Path {
	case "/v1/embeddings":
		type one struct {
			Index     int       `json:"index"`
			Embedding []float32 `json:"embedding"`
		}
		var out struct {
			Data []one `json:"data"`
		}
		for i, text := range body.Input {
			out.Data = append(out.Data, one{i, Meaning(text)})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
	case "/v1/chat/completions":
		w.Header().Set("Content-Type", "text/event-stream")
		// A few letters at a time, as a model writes.
		for rest := []rune(reply(body.Messages)); len(rest) > 0; {
			n := min(3, len(rest))
			words, _ := json.Marshal(string(rest[:n]))
			rest = rest[n:]
			_, _ = fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s}}]}\n\n", words)
			w.(http.Flusher).Flush()
		}
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	default:
		http.NotFound(w, r)
	}
}

// groups are words that mean much the same.
var groups = [][]string{
	{"car", "vehicle", "engine", "garage", "tires", "brakes"},
	{"soup", "recipe", "cook", "dinner", "onions", "oven"},
	{"roof", "leak", "gutter", "shingles", "attic"},
	{"doctor", "health", "pills", "dentist", "teeth"},
	{"money", "bank", "tax", "salary", "invoice"},
}

// Meaning is what a text means.
func Meaning(text string) []float32 {
	out := make([]float32, len(groups)+1)
	out[len(groups)] = 0.1
	for _, word := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return r < 'a' || r > 'z' }) {
		for i, g := range groups {
			for _, w := range g {
				if w == word {
					out[i]++
				}
			}
		}
	}
	return out
}
