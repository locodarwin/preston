package httpapi

import (
	"fmt"
	"reflect"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/db"
	"github.com/locodarwin/preston/server/internal/dbtest"
	"github.com/locodarwin/preston/server/internal/ids"
)

// A device names a page's picture before it can send it. Sent again with the
// same ID it is the same row, and stored once; the ID is no use for another
// file, page, person or library, all told so in the same words.
func TestAnAttachmentSentAgain(t *testing.T) {
	dbtest.Each(t, func(t *testing.T, d *db.DB) {
		s, _, dir := nearlyFull(t, d, 64*mb)
		c := s.browser(t)
		s.setup(t, c)
		_, team := c.do("POST", "/libraries", map[string]string{"name": "Team"})
		_, away := c.do("POST", "/libraries", map[string]string{"name": "Away"})
		ws, other := team["id"].(string), away["id"].(string)
		dana := s.join(t, c, ws, "dana@example.com", "Dana", "member")
		gus := s.join(t, c, ws, "gus@example.com", "Gus", "guest")
		page, beside, elsewhere := c.biblePage(ws, "", "Korrin"), c.biblePage(ws, "", "Tides"), c.biblePage(other, "", "Away")
		to := func(ws, page string) string { return "/libraries/" + ws + "/pages/" + page + "/attachments" }
		as := func(id string) map[string]string { return map[string]string{"attachment_id": id} }

		id := uuid.NewString()
		code, first := s.uploadFile(t, c, to(ws, page), as(id), "Korrin.png", "a face")
		if code != 201 || first["id"] != id {
			t.Fatalf("upload = %d %v", code, first)
		}
		kept, _, _ := stored(dir)
		if code, again := s.uploadFile(t, c, to(ws, page), as(id), "Other name.png", "a face"); code != 201 || !reflect.DeepEqual(again, first) {
			t.Errorf("sent again = %d %v, want %v", code, again, first)
		}
		// Now that it is there, the page can have it as its picture.
		if resp, raw := c.request("PATCH", "/libraries/"+ws+"/pages/"+page, map[string]any{"picture_id": id}); resp.StatusCode != 200 {
			t.Errorf("as the picture = %d %s", resp.StatusCode, raw)
		}

		said := map[string]bool{}
		for what, u := range map[string]struct {
			c          *client
			path, body string
		}{
			"other bytes":     {c, to(ws, page), "a mask"},
			"fewer bytes":     {c, to(ws, page), "a"},
			"more bytes":      {c, to(ws, page), "a face, older"},
			"another page":    {c, to(ws, beside), "a face"},
			"another person":  {dana, to(ws, page), "a face"},
			"another library": {c, to(other, elsewhere), "a face"},
		} {
			code, out := s.uploadFile(t, u.c, u.path, as(id), "Korrin.png", u.body)
			if code != 409 {
				t.Errorf("%s = %d %v", what, code, out)
			}
			said[fmt.Sprint(out)] = true
		}
		if len(said) != 1 {
			t.Errorf("refused in different words: %v", said)
		}
		for what, bad := range map[string]string{"empty": "", "no ID": "a/b", "one Preston works out": ids.Pair(page, id)} {
			if code, out := s.uploadFile(t, c, to(ws, page), as(bad), "Korrin.png", "x"); code != 400 {
				t.Errorf("%s = %d %v", what, code, out)
			}
		}
		// A guest who does not have the page is told that, whatever the ID.
		_, taken := s.uploadFile(t, gus, to(ws, page), as(id), "Korrin.png", "a face")
		code, fresh := s.uploadFile(t, gus, to(ws, page), as(uuid.NewString()), "Korrin.png", "a face")
		if code != 404 || !reflect.DeepEqual(taken, fresh) {
			t.Errorf("a guest without the page: %d, %v, %v", code, taken, fresh)
		}
		if now, _, _ := stored(dir); now != kept {
			t.Errorf("%d bytes kept, want %d", now, kept)
		}

		// Sent twice at once, it is one too.
		id = uuid.NewString()
		var wg sync.WaitGroup
		codes := make([]int, 2)
		for i := range codes {
			wg.Go(func() { codes[i], _ = s.uploadFile(t, c, to(ws, page), as(id), "Tides.png", "once") })
		}
		wg.Wait()
		var n int
		if err := d.QueryRowContext(t.Context(), "SELECT COUNT(*) FROM page_attachments").Scan(&n); err != nil {
			t.Fatal(err)
		}
		if now, _, _ := stored(dir); codes[0] != 201 || codes[1] != 201 || n != 2 || now != kept+4 {
			t.Errorf("at once = %v, %d rows, %d bytes, want 2 rows and %d", codes, n, now, kept+4)
		}
	})
}
