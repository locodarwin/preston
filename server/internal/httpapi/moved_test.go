package httpapi

import (
	"testing"

	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A notebook that takes one from another Preston is made once, and is then the same one
// each time it is asked for, until it is deleted.
func TestANotebookForOneFromElsewhereIsMadeOnce(t *testing.T) {
	s := newServerWith(t, dbtest.Open(t), nil)
	c := s.browser(t)
	s.setup(t, c)
	ask := func(from string) (int, string) {
		resp, body := c.do("POST", "/notebooks", map[string]any{"name": "House", "movedFrom": from})
		id, _ := body["id"].(string)
		return resp.StatusCode, id
	}
	code, first := ask("0191-there")
	if code != 201 || first == "" {
		t.Fatalf("made = %d %q", code, first)
	}
	if _, again := ask("0191-there"); again != first {
		t.Errorf("asked again it is %s, not %s", again, first)
	}
	if _, other := ask("0191-other"); other == first {
		t.Error("another notebook is the same one")
	}
	if _, list := c.doList("GET", "/notebooks/"+first+"/note-templates"); len(list) != 0 {
		t.Errorf("it has templates of its own: %v", list)
	}
	if resp, _ := c.do("DELETE", "/notebooks/"+first, map[string]any{"name": "House"}); resp.StatusCode >= 300 {
		t.Fatalf("delete = %d", resp.StatusCode)
	}
	if code, now := ask("0191-there"); code != 201 || now == first {
		t.Errorf("after it was deleted = %d %s", code, now)
	}
	if code, _ := ask(""); code != 400 {
		t.Errorf("of nothing = %d", code)
	}
}
