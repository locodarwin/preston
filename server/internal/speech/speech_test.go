package speech

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/speechtest"
)

func TestAnAddressIsKeptAsItIsUsed(t *testing.T) {
	for in, want := range map[string]string{
		"":                                   "",
		"192.168.1.20:8000":                  "http://192.168.1.20:8000/v1",
		"http://nas:9000/":                   "http://nas:9000/v1",
		"https://api.example.com/v1/":        "https://api.example.com/v1",
		"https://example.com/openai/v2 ":     "https://example.com/openai/v2",
		"http://nas/v1/audio/transcriptions": "http://nas/v1",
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

// Only the address that was set is reached, whatever it answers.
func TestARedirectIsNotFollowed(t *testing.T) {
	reached := false
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
	defer other.Close()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer s.Close()
	_, err := New().Hear(context.Background(), Place{Address: s.URL, Model: "m"}, sound())
	if err == nil || reached {
		t.Errorf("reached the other: %v, %v", reached, err)
	}
}

func TestWhatGoesWrongIsSaidInPlainWords(t *testing.T) {
	answers := func(h http.HandlerFunc) string {
		t.Helper()
		s := httptest.NewServer(h)
		defer s.Close()
		_, err := New().Hear(context.Background(), Place{Address: s.URL, Model: "m"}, sound())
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
	} {
		if got := answers(h); !strings.Contains(got, want) {
			t.Errorf("%q, want it to say %q", got, want)
		}
	}
	_, err := New().Hear(context.Background(), Place{Address: "http://127.0.0.1:1", Model: "m"}, sound())
	if err == nil || !strings.Contains(err.Error(), "can't be reached") {
		t.Errorf("nobody there: %v", err)
	}
}

func sound() Sound {
	return Sound{Ending: "wav", Mime: "audio/wav", Size: 5, Bytes: strings.NewReader("sound")}
}

func TestASoundBecomesText(t *testing.T) {
	s := speechtest.New(t)
	s.Say(" Call\u0007 the dentist. ")
	got, err := New().Hear(context.Background(), Place{Address: s.Address(), Model: "m", Key: "k"}, sound())
	if err != nil || got != "Call the dentist." {
		t.Errorf("%q, %v", got, err)
	}
	if heard, keys := s.Heard(), s.Keys(); len(heard) != 1 || heard[0] != "recording.wav sound" || keys[0] != "k" {
		t.Errorf("sent %q with the keys %v", heard, keys)
	}
}
