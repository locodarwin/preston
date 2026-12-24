package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A link's title is read for whoever is signed in, and never from inside the
// network: not even an address that images may come from.
func TestLinkTitleStaysOutside(t *testing.T) {
	asked := false
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked = true
		_, _ = w.Write([]byte("<!doctype html><title>Inside</title>"))
	}))
	defer site.Close()
	at := netip.MustParseAddrPort(site.Listener.Addr().String())
	s := newServerWith(t, dbtest.Open(t), func(d *Deps) { d.ImageLinkAllow = []netip.AddrPort{at} })
	owner := s.browser(t)
	s.setup(t, owner)
	if resp, body := owner.do("POST", "/link-titles", map[string]any{"url": site.URL}); resp.StatusCode != 422 || body["error"] != "no_title" {
		t.Errorf("an address inside = %d %v", resp.StatusCode, body)
	}
	if asked {
		t.Error("the server inside the network was asked")
	}
	if resp, _ := s.browser(t).do("POST", "/link-titles", map[string]any{"url": "https://example.org/"}); resp.StatusCode != 401 {
		t.Errorf("signed out = %d", resp.StatusCode)
	}
}
