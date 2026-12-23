package httpapi

import (
	"bytes"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/dbtest"
)

// An image put in by its link is fetched by the server into the note's
// attachments, as an upload of it would be, by whoever may write there; anything else the site serves, or anything inside the network, is
// refused with words to show.
func TestLinkedImages(t *testing.T) {
	var pic bytes.Buffer
	if err := png.Encode(&pic, image.NewRGBA(image.Rect(0, 0, 3, 3))); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/cat.png", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(pic.Bytes()) })
	mux.HandleFunc("/page.png", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("<!doctype html><title>Not a picture</title>"))
	})
	// A picture past the limit: a PNG's start, then more bytes than an upload may hold.
	mux.HandleFunc("/huge.png", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(pic.Bytes()[:16])
		_, _ = io.CopyN(w, zeros{}, MaxUpload)
	})
	site := httptest.NewServer(mux)
	defer site.Close()
	at := netip.MustParseAddrPort(site.Listener.Addr().String())

	s := newServerWith(t, dbtest.Open(t), func(d *Deps) { d.ImageLinkAllow = []netip.AddrPort{at} })
	owner := s.browser(t)
	s.setup(t, owner)
	_, made := owner.do("POST", "/notebooks", map[string]string{"name": "Team"})
	ws := made["id"].(string)
	note := owner.note(ws, owner.subnotebook(ws, "Garden"), "Beds")
	fetch := func(c *client, path, address string) (int, map[string]any) {
		t.Helper()
		resp, body := c.do("POST", "/notebooks/"+ws+"/"+path+"/linked-images", map[string]any{"url": address})
		return resp.StatusCode, body
	}

	status, row := fetch(owner, "notes/"+note, site.URL+"/cat.png")
	if status != 201 || row["entity"] != "note_attachment" {
		t.Fatalf("a note's image = %d %v", status, row)
	}
	f := row["fields"].(map[string]any)
	if f["filename"] != "cat.png" || f["mime"] != "image/png" || f["size"] != float64(pic.Len()) || f["note_id"] != note {
		t.Fatalf("its row = %v", f)
	}
	// It is served from Preston, as any attachment is.
	resp, got := owner.fetch("/api/v1/notebooks/"+ws+"/attachments/"+row["id"].(string)+"/file", nil)
	if resp.StatusCode != 200 || !bytes.Equal(got, pic.Bytes()) || resp.Header.Get("Content-Type") != "image/png" {
		t.Fatalf("served = %d %q, %d bytes", resp.StatusCode, resp.Header.Get("Content-Type"), len(got))
	}

	for _, c := range []struct {
		address string
		status  int
		code    string
	}{
		{site.URL + "/page.png", 422, "not_image"},
		{site.URL + "/missing.png", 422, "unfetchable"},
		{site.URL + "/huge.png", 413, "too_large"},
		{"http://127.0.0.1:1/cat.png", 422, "refused"},
		{"http://192.168.0.10/cat.png", 422, "refused"},
		{"http://localhost/cat.png", 422, "refused"},
		{"javascript:alert(1)", 400, "invalid"},
	} {
		status, body := fetch(owner, "notes/"+note, c.address)
		if status != c.status || body["error"] != c.code || body["message"] == "" {
			t.Errorf("%s = %d %v, want %d %s", c.address, status, body, c.status, c.code)
		}
	}

	// Someone who may not write to the note can't have it fetched.
	guest := s.join(t, owner, ws, "guest@example.com", "Gus", "guest")
	if status, body := fetch(guest, "notes/"+note, site.URL+"/cat.png"); status != 404 {
		t.Errorf("a guest without the subnotebook = %d %v", status, body)
	}
	other := uuid.NewString()
	if status, _ := fetch(owner, "notes/"+other, site.URL+"/cat.png"); status != 404 {
		t.Errorf("no such note = %d", status)
	}

	// Each person may have only so many fetched.
	limited := 0
	for range 20 {
		if status, _ := fetch(owner, "notes/"+note, site.URL+"/cat.png"); status == 429 {
			limited++
		}
	}
	if limited == 0 {
		t.Error("fetches were never limited")
	}
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}
