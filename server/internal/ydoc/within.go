package ydoc

import (
	"unicode"
	"unicode/utf16"

	"github.com/reearth/ygo/crdt"
)

// changer turns blocks of a Yjs document into others. With fine it goes into a
// block that is much like the one that takes its place, down to its words, so that
// someone typing in it meanwhile loses nothing. Without, a block that differs is
// replaced whole.
type changer struct {
	txn  *crdt.Transaction
	fine bool
}

// alikeEnough is how much of two blocks must be the same for one to become the other
// rather than take its place.
const alikeEnough = 0.3

// children turns the blocks in a parent from old into next, from the end, so that
// earlier indexes stay where they are.
func (c changer) children(in inserter, frag *crdt.YXmlFragment, old, next []*Node) {
	ok, nk := make([]string, len(old)), make([]string, len(next))
	for i, b := range old {
		ok[i] = Canonical(b)
	}
	for j, b := range next {
		nk[j] = Canonical(b)
	}
	pairs := shared(ok, nk)
	kids := frag.Children()
	for k := len(pairs) - 1; k >= 0; k-- {
		os, ns := 0, 0
		if k > 0 {
			os, ns = pairs[k-1].i+1, pairs[k-1].j+1
		}
		oe, ne := pairs[k].i, pairs[k].j
		if c.fine && len(kids) == len(old) {
			like := alike(old[os:oe], next[ns:ne])
			for l := len(like) - 1; l >= 0; l-- {
				i, j := os+like[l].i, ns+like[l].j
				el, isElement := kids[i].(*crdt.YXmlElement)
				if !isElement || !c.can(el, old[i], next[j]) {
					continue
				}
				c.swap(in, frag, i+1, oe, next[j+1:ne])
				c.element(el, old[i], next[j])
				oe, ne = i, j
			}
		}
		c.swap(in, frag, os, oe, next[ns:ne])
	}
}

// swap puts blocks in the place of those from one index to another.
func (c changer) swap(in inserter, frag *crdt.YXmlFragment, from, to int, next []*Node) {
	if to > from {
		frag.Delete(c.txn, from, to-from)
	}
	if len(next) > 0 {
		build(c.txn, in, from, next)
	}
}

func allText(nodes []*Node) bool {
	for _, n := range nodes {
		if !n.IsText() {
			return false
		}
	}
	return true
}

func noText(nodes []*Node) bool {
	for _, n := range nodes {
		if n.IsText() {
			return false
		}
	}
	return true
}

// can is whether an element can become next from the inside.
func (c changer) can(el *crdt.YXmlElement, old, next *Node) bool {
	kids := el.Children()
	if allText(old.Content) && allText(next.Content) {
		if len(kids) == 0 {
			return true
		}
		_, isText := kids[0].(*crdt.YXmlText)
		return len(kids) == 1 && isText
	}
	return noText(old.Content) && noText(next.Content) && len(kids) == len(old.Content)
}

func (c changer) element(el *crdt.YXmlElement, old, next *Node) {
	kids := el.Children()
	switch {
	case !allText(old.Content) || !allText(next.Content):
		c.children(el, &el.YXmlFragment, old.Content, next.Content)
	case len(kids) == 0:
		if len(next.Content) > 0 {
			build(c.txn, el, 0, next.Content)
		}
	default:
		words(c.txn, kids[0].(*crdt.YXmlText), old.Content, next.Content)
	}
}

// word is a piece of a text and its marks.
type word struct {
	text string
	node *Node
	key  string
}

// pieces is a run of text in pieces: words, spaces, and each other sign by itself.
func pieces(nodes []*Node) []word {
	var out []word
	for _, n := range nodes {
		marks := Canonical(&Node{Type: "text", Marks: n.Marks})
		add := func(s string) { out = append(out, word{s, n, s + "\x00" + marks}) }
		kind := func(r rune) int {
			switch {
			case unicode.IsLetter(r), unicode.IsNumber(r), unicode.Is(unicode.M, r), r == 0x200d:
				return 1
			case unicode.IsSpace(r):
				return 2
			}
			return 0
		}
		from, last := 0, -1
		for i, r := range n.Text {
			k := kind(r)
			if i > from && (k != last || k == 0) {
				add(n.Text[from:i])
				from = i
			}
			last = k
		}
		if from < len(n.Text) {
			add(n.Text[from:])
		}
	}
	return out
}

func units(s string) int { return len(utf16.Encode([]rune(s))) }

// words turns a text into another by taking out and putting in only the words that differ.
func words(txn *crdt.Transaction, t *crdt.YXmlText, old, next []*Node) {
	a, b := pieces(old), pieces(next)
	keys := func(ws []word) []string {
		out := make([]string, len(ws))
		for i, w := range ws {
			out[i] = w.key
		}
		return out
	}
	var ds []crdt.Delta
	stays := 0
	i, j := 0, 0
	for _, p := range shared(keys(a), keys(b)) {
		gone := 0
		for ; i < p.i; i++ {
			gone += units(a[i].text)
		}
		if (gone > 0 || j < p.j) && stays > 0 {
			ds = append(ds, crdt.Delta{Op: crdt.DeltaOpRetain, Retain: stays})
			stays = 0
		}
		for ; j < p.j; j++ {
			attrs := crdt.Attributes{}
			for _, m := range b[j].node.Marks {
				attrs[m.Type] = markAttrs(m)
			}
			if n := len(ds); n > 0 && j > 0 && b[j-1].node == b[j].node && ds[n-1].Op == crdt.DeltaOpInsert {
				ds[n-1].Insert = ds[n-1].Insert.(string) + b[j].text
				continue
			}
			ds = append(ds, crdt.Delta{Op: crdt.DeltaOpInsert, Insert: b[j].text, Attributes: attrs})
		}
		if gone > 0 {
			ds = append(ds, crdt.Delta{Op: crdt.DeltaOpDelete, Delete: gone})
		}
		if p.i < len(a) {
			stays += units(a[p.i].text)
		}
		i, j = p.i+1, p.j+1
	}
	t.ApplyDelta(txn, ds)
}

// alike pairs blocks with those that take their place, in order, so that as much as
// possible stays.
func alike(old, next []*Node) []pair {
	n, m := len(old), len(next)
	if n == 0 || m == 0 || n*m > 10_000 {
		return nil
	}
	a, b := make([]map[string]int, n), make([]map[string]int, m)
	for i, x := range old {
		a[i] = bagOf(x)
	}
	for j, x := range next {
		b[j] = bagOf(x)
	}
	w := m + 1
	score, best := make([]float64, n*m), make([]float64, (n+1)*w)
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if sameKind(old[i], next[j]) {
				score[i*m+j] = inCommon(a[i], b[j])
			}
			best[i*w+j] = max(best[(i+1)*w+j], best[i*w+j+1])
			if s := score[i*m+j]; s >= alikeEnough {
				best[i*w+j] = max(best[i*w+j], best[(i+1)*w+j+1]+s)
			}
		}
	}
	var out []pair
	for i, j := 0, 0; i < n && j < m; {
		s := score[i*m+j]
		switch {
		case s >= alikeEnough && best[i*w+j] == best[(i+1)*w+j+1]+s:
			out = append(out, pair{i, j})
			i++
			j++
		case best[(i+1)*w+j] >= best[i*w+j+1]:
			i++
		default:
			j++
		}
	}
	return out
}

// sameKind is whether two blocks differ only in what is in them.
func sameKind(a, b *Node) bool {
	return !a.IsText() && a.Type == b.Type && Canonical(&Node{Type: a.Type, Attrs: a.Attrs}) == Canonical(&Node{Type: b.Type, Attrs: b.Attrs})
}

// bagOf counts the words in a block.
func bagOf(n *Node) map[string]int {
	out := map[string]int{}
	var walk func(*Node)
	walk = func(n *Node) {
		if n.IsText() {
			for _, w := range pieces([]*Node{{Type: "text", Text: n.Text}}) {
				if !unicode.IsSpace([]rune(w.text)[0]) {
					out[w.text]++
				}
			}
		}
		for _, k := range n.Content {
			walk(k)
		}
	}
	walk(n)
	return out
}

// inCommon is how much of two bags of words is the same, from 0 to 1.
func inCommon(a, b map[string]int) float64 {
	total, both := 0, 0
	for w, n := range a {
		total += n
		both += min(n, b[w])
	}
	for _, n := range b {
		total += n
	}
	if total == 0 {
		return 1
	}
	return 2 * float64(both) / float64(total)
}
