package ydoc

import (
	"testing"

	"github.com/reearth/ygo/crdt"
)

// Two people who begin to write in the same empty table cell at once write in one
// text only when it is there already: web/src/lib/docs/liveText.ts says why.
func TestEmptyLinesHaveTheirText(t *testing.T) {
	update, err := Replace(nil, Parse("| Kind | Found |\n| --- | --- |\n| Crab |  |"), 7)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := load(1, false, update)
	if err != nil {
		t.Fatal(err)
	}
	lines := 0
	var walk func(n any)
	walk = func(n any) {
		e, ok := n.(*crdt.YXmlElement)
		if !ok {
			return
		}
		if textblocks[e.NodeName] {
			lines++
			if n := len(e.Children()); n != 1 {
				t.Errorf("line %d holds %d texts, want 1", lines, n)
			}
		}
		for _, c := range e.Children() {
			walk(c)
		}
	}
	for _, c := range doc.GetXmlFragment(Fragment).Children() {
		walk(c)
	}
	if lines < 4 {
		t.Fatalf("%d lines", lines)
	}
}
