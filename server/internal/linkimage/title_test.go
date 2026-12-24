package linkimage_test

import (
	"context"
	"net/http"
	"net/netip"
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/linkimage"
)

func TestTitle(t *testing.T) {
	const page = "text/html; charset=utf-8"
	var asked http.Header
	s, at := site(t, map[string]http.HandlerFunc{
		"/plain": func(w http.ResponseWriter, r *http.Request) {
			asked = r.Header.Clone()
			w.Header().Set("Content-Type", page)
			_, _ = w.Write([]byte("<!doctype html><html><head><title>\n  Bread &amp; butter\n\tpudding </title></head><body>x</body></html>"))
		},
		"/latin":   serve([]byte("<meta charset=iso-8859-1><title>Caf\xe9</title>"), "text/html"),
		"/turned":  serve([]byte("<title>a\u202eb\u0000c</title>"), page),
		"/long":    serve([]byte("<title>"+strings.Repeat("\u00e9", 5000)+"</title>"), page),
		"/none":    serve([]byte("<p>Hello</p>"), page),
		"/empty":   serve([]byte("<title></title><p>Hello</p>"), page),
		"/drawing": serve([]byte("<svg><title>A drawing</title></svg>"), page),
		"/late":    serve([]byte("<!--"+strings.Repeat("x", 2<<20)+"--><title>Late</title>"), page),
		"/picture": serve([]byte("<title>Not a page</title>"), "image/png"),
		"/sent-on": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "http://127.0.0.1:1/", http.StatusFound)
		},
	})
	f := linkimage.New([]netip.AddrPort{at})
	for path, want := range map[string]string{
		"/plain":   "Bread & butter pudding",
		"/latin":   "Caf\u00e9",
		"/turned":  "abc",
		"/long":    strings.Repeat("\u00e9", 199) + "\u2026",
		"/none":    "",
		"/empty":   "",
		"/drawing": "",
		"/late":    "",
		"/picture": "",
		"/sent-on": "",
		"/missing": "",
	} {
		got, err := f.Title(context.Background(), s.URL+path)
		if got != want || (err == nil) != (want != "") {
			t.Errorf("%s = %q, %v; want %q", path, got, err, want)
		}
	}
	for _, h := range []string{"Cookie", "Referer", "Authorization", "X-Forwarded-For"} {
		if asked.Get(h) != "" {
			t.Errorf("the site was sent %s: %q", h, asked.Get(h))
		}
	}
}

// One that allows no address inside reaches none, and does not say why.
func TestTitleRefusesTheInside(t *testing.T) {
	var asked bool
	s, _ := site(t, map[string]http.HandlerFunc{"/": func(http.ResponseWriter, *http.Request) { asked = true }})
	f := linkimage.New(nil)
	for _, address := range []string{s.URL, "http://localhost/", "http://192.168.1.1/", "http://[::1]/", "http://nas.local/", "file:///etc/passwd", "ftp://example.org/", ""} {
		if title, err := f.Title(context.Background(), address); title != "" || code(err) != "no_title" {
			t.Errorf("%q = %q, %v", address, title, err)
		}
	}
	if asked {
		t.Error("a server inside the network was asked")
	}
}
