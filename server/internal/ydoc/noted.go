package ydoc

import "strings"

// Notes on where letters went. The app keeps them in a document's root maps, a key for each
// note, and takes the old ones away (web/src/lib/livetext/kept.ts). Yjs keeps of a deleted key
// all that says where it was, its name and its map's, some seventy bytes, for as long as the
// document lives. Nothing can come after such a key, as each is written once: so where rows
// are merged, all that is kept of it is that something was there, which takes two.

// notedMaps are what the names of those maps begin with.
var notedMaps = []string{"__tiptap_position_migrations:", "moves:seen"}

type structID struct{ client, clock uint64 }

// part is one struct of an update as it stands in it.
type part struct {
	from, to int
	clock    uint64
	length   uint64
	gap      bool // to be kept as a gap
}

// dropNoted is an update with the deleted notes in it kept as gaps, or as it was when there
// are none, or when it can't be followed.
func dropNoted(update []byte) []byte {
	type group struct {
		client uint64
		parts  []part
	}
	r := &partReader{b: update}
	var groups []group
	n := r.count()
	named := map[structID]bool{} // what a struct stands after or before
	gaps := map[structID][2]int{}
	for range n {
		structs := r.count()
		g := group{client: r.uint()}
		clock := r.uint()
		for range structs {
			p := part{from: r.at, clock: clock}
			info := r.byte()
			switch kind := info & 0x1f; kind {
			case 0:
				p.length = r.uint()
			case 10:
				return update // a hole, in an update that is no whole document
			default:
				p.length = r.itemLength(info, named, &p)
			}
			if r.bad || p.length == 0 {
				return update
			}
			p.to = r.at
			if p.gap {
				gaps[structID{g.client, clock}] = [2]int{len(groups), len(g.parts)}
			}
			clock += p.length
			g.parts = append(g.parts, p)
		}
		groups = append(groups, g)
	}
	rest := update[r.at:]
	for id := range named {
		if at, ok := gaps[id]; ok {
			groups[at[0]].parts[at[1]].gap = false
			delete(gaps, id)
		}
	}
	if len(gaps) == 0 {
		return update
	}
	out := appendUint(make([]byte, 0, len(update)), uint64(len(groups)))
	for _, g := range groups {
		// Gaps side by side are one.
		kept := g.parts[:0]
		isGap := func(p part) bool { return p.gap || update[p.from]&0x1f == 0 }
		for _, p := range g.parts {
			if last := len(kept) - 1; last >= 0 && isGap(p) && isGap(kept[last]) {
				kept[last].length += p.length
				kept[last].gap = true
				continue
			}
			kept = append(kept, p)
		}
		out = appendUint(out, uint64(len(kept)))
		out = appendUint(out, g.client)
		out = appendUint(out, kept[0].clock)
		for _, p := range kept {
			if p.gap {
				out = appendUint(append(out, 0), p.length)
			} else {
				out = append(out, update[p.from:p.to]...)
			}
		}
	}
	return append(out, rest...)
}

func appendUint(b []byte, v uint64) []byte {
	for v >= 0x80 {
		b = append(b, byte(v)|0x80)
		v >>= 7
	}
	return append(b, byte(v))
}

// itemLength reads an item, says how many clocks it takes, and marks what it stands beside
// and whether it is a deleted note.
func (r *partReader) itemLength(info byte, named map[structID]bool, p *part) uint64 {
	if info&0x80 != 0 {
		named[structID{r.uint(), r.uint()}] = true
	}
	if info&0x40 != 0 {
		named[structID{r.uint(), r.uint()}] = true
	}
	noted := false
	if info&0xc0 == 0 {
		if r.uint() == 1 {
			name := string(r.text())
			for _, m := range notedMaps {
				noted = noted || strings.HasPrefix(name, m)
			}
		} else {
			r.uint()
			r.uint()
		}
		if info&0x20 != 0 {
			r.str()
		} else {
			noted = false
		}
	}
	at := r.at
	switch info & 0x1f {
	case 1:
		n := r.uint()
		p.gap = noted && n == 1
		return n
	case 2, 8: // as many as it lists
		n := uint64(r.count())
		r.at = at
		r.content(info)
		return n
	case 4: // text, counted as JavaScript does
		return utf16Length(r.text())
	default:
		r.content(info)
		return 1
	}
}

func utf16Length(b []byte) uint64 {
	var n uint64
	for _, c := range string(b) {
		n++
		if c > 0xffff {
			n++
		}
	}
	return n
}
