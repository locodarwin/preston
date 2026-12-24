package ydoc

import (
	"slices"
	"testing"

	"github.com/reearth/ygo/crdt"
)

// An empty line has no text: a line break or a picture put in it would take the place
// of one, with what someone else is typing in it. web/src/lib/docs/liveText.ts says more.
func TestEmptyLinesHaveNoText(t *testing.T) {
	update, err := Replace(nil, Parse("Tide\n\n&nbsp;\n\n- \n\n| Kind |\n| --- |\n|  |"), 7)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := load(1, false, update)
	if err != nil {
		t.Fatal(err)
	}
	var texts []int
	var walk func(n any)
	walk = func(n any) {
		e, ok := n.(*crdt.YXmlElement)
		if !ok {
			return
		}
		if textblocks[e.NodeName] {
			texts = append(texts, len(e.Children()))
		}
		for _, c := range e.Children() {
			walk(c)
		}
	}
	for _, c := range doc.GetXmlFragment(Fragment).Children() {
		walk(c)
	}
	// Tide, the empty line, the empty item, Kind and the cell below it.
	if want := []int{1, 0, 0, 1, 0}; !slices.Equal(texts, want) {
		t.Errorf("the lines hold %v texts, want %v", texts, want)
	}
}
