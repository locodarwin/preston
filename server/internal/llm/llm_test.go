package llm

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/llmtest"
)

func TestAnAddressIsKeptAsItIsUsed(t *testing.T) {
	for in, want := range map[string]string{
		"":                               "",
		"192.168.1.20:11434":             "http://192.168.1.20:11434/v1",
		"http://nas:11434/":              "http://nas:11434/v1",
		"https://api.example.com/v1/":    "https://api.example.com/v1",
		"https://example.com/openai/v2 ": "https://example.com/openai/v2",
		"http://nas/v1/chat/completions": "http://nas/v1",
	} {
		if got, err := CleanAddress(in); got != want || err != nil {
			t.Errorf("CleanAddress(%q) = %q, %v, want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"ftp://nas/v1", "http://me:secret@nas/v1", "http://nas/v1?key=1", "file:///etc/passwd", "http://"} {
		if got, err := CleanAddress(in); err == nil {
			t.Errorf("CleanAddress(%q) = %q, want it refused", in, got)
		}
	}
}

func TestChatHandsOverTheWordsAsTheyCome(t *testing.T) {
	s := llmtest.New(t)
	s.Reply(func(m []llmtest.Message) string { return "You asked: " + m[0].Content + " Ünïcode." })
	var parts []string
	err := New().Chat(context.Background(), Place{Address: s.Address(), Model: "m", Key: "k"}, []Message{{Role: "user", Content: "why?"}}, 100, func(w string) error {
		parts = append(parts, w)
		return nil
	})
	if got := strings.Join(parts, ""); err != nil || got != "You asked: why? Ünïcode." || len(parts) < 5 {
		t.Errorf("%q in %d parts, %v", got, len(parts), err)
	}
	if keys := s.Keys(); len(keys) != 1 || keys[0] != "k" {
		t.Errorf("keys %v", keys)
	}
	stop := errors.New("enough")
	if err := New().Chat(context.Background(), Place{Address: s.Address(), Model: "m"}, nil2(), 100, func(string) error { return stop }); !errors.Is(err, stop) {
		t.Errorf("stopped: %v", err)
	}
}

func nil2() []Message { return []Message{{Role: "user", Content: "x"}} }

// Only the address that was set is reached, whatever it answers.
func TestARedirectIsNotFollowed(t *testing.T) {
	reached := false
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
	defer other.Close()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer s.Close()
	_, err := New().Embed(context.Background(), Place{Address: s.URL, Model: "m"}, []string{"secret"})
	if err == nil || reached {
		t.Errorf("reached the other: %v, %v", reached, err)
	}
}

func TestWhatGoesWrongIsSaidInPlainWords(t *testing.T) {
	answers := func(h http.HandlerFunc) string {
		t.Helper()
		s := httptest.NewServer(h)
		defer s.Close()
		c := New()
		c.first, c.next = 100*time.Millisecond, 100*time.Millisecond
		err := c.Chat(context.Background(), Place{Address: s.URL, Model: "m"}, nil2(), 10, func(string) error { return nil })
		var e *Error
		if !errors.As(err, &e) {
			t.Fatalf("%v", err)
		}
		return e.Message
	}
	for want, h := range map[string]http.HandlerFunc{
		"wants another key": func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(401) },
		"no such model": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"error":{"message":"no such model"}}`))
		},
		"often ends in /v1": func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404) },
		"too long": func(_ http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			<-r.Context().Done()
		},
	} {
		if got := answers(h); !strings.Contains(got, want) {
			t.Errorf("%q, want it to say %q", got, want)
		}
	}
	err := New().Chat(context.Background(), Place{Address: "http://127.0.0.1:1", Model: "m"}, nil2(), 10, func(string) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "can't be reached") {
		t.Errorf("nobody there: %v", err)
	}
}

// Some models refuse a request that says how long an answer may be.
func TestAModelThatTakesLessIsAskedAgain(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if b, _ := io.ReadAll(r.Body); strings.Contains(string(b), "max_tokens") {
			w.WriteHeader(400)
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"hello"}}]}`))
	}))
	defer s.Close()
	got := ""
	err := New().Chat(context.Background(), Place{Address: s.URL, Model: "m"}, nil2(), 10, func(w string) error { got += w; return nil })
	if got != "hello" || err != nil {
		t.Errorf("%q, %v", got, err)
	}
}
