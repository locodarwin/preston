package ydoc_test

import (
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/ydoc"
)

// Two devices that each add or take away a column at once can leave one of them, or four.
func TestColumnsOfAnyNumber(t *testing.T) {
	for n := range 6 {
		for _, layout := range []any{nil, "", "1:1", "1:2", "1:1:1"} {
			cols := &ydoc.Node{Type: "columns", Attrs: map[string]any{"layout": layout}}
			for range n {
				cols.Content = append(cols.Content, &ydoc.Node{Type: "column", Content: []*ydoc.Node{
					{Type: "paragraph", Content: []*ydoc.Node{{Type: "text", Text: "Tide."}}},
				}})
			}
			md := ydoc.Markdown(&ydoc.Node{Type: "doc", Content: []*ydoc.Node{cols}})
			if got := strings.Count(md, "Tide."); got != n {
				t.Errorf("%d columns with the layout %v: %d of them in %q", n, layout, got, md)
			}
			if got := strings.Contains(md, "columns 1:2"); got != (n == 2 && layout == "1:2") {
				t.Errorf("%d columns with the layout %v: %q", n, layout, md)
			}
		}
	}
}
