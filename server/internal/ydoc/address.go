package ydoc

// Readdress gives every address in a document, a link's or a picture's or drawing's, to
// to, which says what it is from now on. A link that comes back empty is a link no more,
// and its words stay. It returns the new document and whether anything changed; the one
// given is left as it was.
func Readdress(doc *Node, to func(address string, picture bool) string) (*Node, bool) {
	if doc == nil {
		return nil, false
	}
	out, changed := doc.Clone(), false
	var walk func(n *Node)
	walk = func(n *Node) {
		if src, ok := n.Attrs["src"].(string); ok && src != "" {
			if now := to(src, true); now != src {
				n.Attrs["src"], changed = now, true
			}
		}
		for i := 0; i < len(n.Marks); i++ {
			href, ok := n.Marks[i].Attrs["href"].(string)
			if !ok || n.Marks[i].Type != "link" {
				continue
			}
			switch now := to(href, false); now {
			case href:
			case "":
				n.Marks, changed = append(n.Marks[:i:i], n.Marks[i+1:]...), true
				i--
			default:
				n.Marks[i].Attrs["href"], changed = now, true
			}
		}
		for _, c := range n.Content {
			walk(c)
		}
	}
	walk(out)
	return out, changed
}

// Related says whether two documents come from one: whether anything in them was typed
// by the same device in the same sitting. Those that do can be merged, and hold what was
// written in either.
func Related(a, b [][]byte) (bool, error) {
	one, err := load(1, false, a...)
	if err != nil {
		return false, err
	}
	other, err := load(1, false, b...)
	if err != nil {
		return false, err
	}
	have := one.StateVector()
	for client := range other.StateVector() {
		if have[client] > 0 {
			return true, nil
		}
	}
	return false, nil
}
