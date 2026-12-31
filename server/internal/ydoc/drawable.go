package ydoc

// maxNested is how many blocks deep a document may go. A browser that draws one much deeper
// runs out of room for it, and shows nothing.
const maxNested = 500

// Drawable says whether an editor can show a document: nothing in it is too deep, and its
// tables, with every row filled up to the widest, have no more than maxCells cells together.
// An editor makes those cells as it opens, and a few characters can ask for millions: a cell
// says itself how many columns it takes, and one long row widens every other.
func Drawable(doc *Node) bool {
	cells := int64(0)
	var ok func(n *Node, depth int) bool
	ok = func(n *Node, depth int) bool {
		if depth > maxNested {
			return false
		}
		if n.Type == "table" {
			size, sound := grid(n)
			if cells += size; !sound || cells > maxCells {
				return false
			}
		}
		for _, c := range n.Content {
			if !ok(c, depth+1) {
				return false
			}
		}
		return true
	}
	return ok(doc, 0)
}

// grid is how many cells a table has once each row is as wide as the widest, and whether its
// cells' sizes are ones a table can have.
func grid(table *Node) (int64, bool) {
	rows := int64(len(table.Content))
	// The columns taken in a row by cells from above it, and those that end before a row.
	var above, widest int64
	ends := map[int64]int64{}
	for i, row := range table.Content {
		at := int64(i)
		above -= ends[at]
		width := above
		for _, cell := range row.Content {
			cols, sound := cellSize(cell, "colspan")
			down, sound2 := cellSize(cell, "rowspan")
			if !sound || !sound2 {
				return 0, false
			}
			if width += cols; width > maxCells {
				return 0, false
			}
			if down > 1 && at+down > at+1 {
				above += cols
				ends[min(at+down, rows)] += cols
			}
		}
		widest = max(widest, width)
	}
	return widest * rows, true
}

// cellSize is how many columns or rows a cell says it takes: one if it doesn't.
func cellSize(cell *Node, name string) (int64, bool) {
	v := cell.Attr(name)
	if v == nil {
		return 1, true
	}
	n, ok := number(v).(int64)
	return n, ok && n >= 1 && n <= maxCells
}
