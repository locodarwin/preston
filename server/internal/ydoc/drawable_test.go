package ydoc_test

import (
	"strings"
	"testing"

	"github.com/locodarwin/preston/server/internal/ydoc"
)

func cells(n int, attrs map[string]any) *ydoc.Node {
	row := &ydoc.Node{Type: "tableRow"}
	for range n {
		row.Content = append(row.Content, &ydoc.Node{Type: "tableCell", Attrs: attrs, Content: []*ydoc.Node{{Type: "paragraph"}}})
	}
	return row
}

func tableOf(rows ...*ydoc.Node) *ydoc.Node {
	return ydoc.Doc(&ydoc.Node{Type: "table", Content: rows})
}

// An editor fills a table up to its widest row, and lays out every level of what is nested.
func TestWhatAnEditorCanShow(t *testing.T) {
	uneven := []*ydoc.Node{cells(300, nil)}
	for range 300 {
		uneven = append(uneven, cells(1, nil))
	}
	deep := &ydoc.Node{Type: "paragraph"}
	for range 600 {
		deep = &ydoc.Node{Type: "blockquote", Content: []*ydoc.Node{deep}}
	}
	tall := []*ydoc.Node{cells(2, map[string]any{"rowspan": 3, "colspan": 2})}
	for range 200 {
		tall = append(tall, cells(4, map[string]any{"rowspan": 1.0, "colspan": 1.0}))
	}
	for what, c := range map[string]struct {
		doc *ydoc.Node
		ok  bool
	}{
		"a real table":              {tableOf(cells(8, nil), cells(8, nil), cells(3, map[string]any{"colspan": 2})), true},
		"cells across rows":         {tableOf(tall...), true},
		"one cell across a million": {tableOf(cells(1, map[string]any{"colspan": 1_000_000}), cells(1, nil)), false},
		"one across 40,000 of two":  {tableOf(cells(1, map[string]any{"colspan": 40_000}), cells(1, nil)), false},
		"a long row over short":     {tableOf(uneven...), false},
		"a size in words":           {tableOf(cells(1, map[string]any{"colspan": "5"})), false},
		"a size below one":          {tableOf(cells(1, map[string]any{"rowspan": -1})), false},
		"quotes in quotes":          {ydoc.Doc(deep), false},
		"many markers":              {ydoc.Parse("<!-- preston:table -->\n" + strings.Repeat("a\n\n", 5)), true},
	} {
		if got := ydoc.Drawable(c.doc); got != c.ok {
			t.Errorf("%s: %v", what, got)
		}
	}
	// Two that are each small enough are too much together.
	half := cells(1, map[string]any{"colspan": 15_000})
	one := &ydoc.Node{Type: "table", Content: []*ydoc.Node{half, cells(1, nil)}}
	if !ydoc.Drawable(ydoc.Doc(one)) || ydoc.Drawable(ydoc.Doc(one, one)) {
		t.Error("the tables of a note are not counted together")
	}
}
