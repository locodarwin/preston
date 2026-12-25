package ydoc

import (
	"fmt"
	"testing"

	"github.com/reearth/ygo/crdt"
)

// A note on where letters went that was taken away again weighs next to nothing once the
// rows are merged. Yjs keeps the names of its key and its map for good.
func TestNotesTakenAwayWeighNothing(t *testing.T) {
	const name = "__tiptap_position_migrations:root:default"
	d := crdt.New(crdt.WithClientID(7), crdt.WithGC(false))
	frag, moves, others := d.GetXmlFragment(Fragment), d.GetMap(name), d.GetMap("others")
	var p *crdt.YXmlElement
	d.Transact(func(tr *crdt.Transaction) {
		p = crdt.NewYXmlElement("paragraph")
		frag.Insert(tr, 0, p)
	})
	text := crdt.NewYXmlText()
	d.Transact(func(tr *crdt.Transaction) { p.Insert(tr, 0, text) })
	key := func(i int) string { return fmt.Sprintf("%d:%d", 4_000_000_000+i, i) }
	const many = 1000
	for i := range many {
		d.Transact(func(tr *crdt.Transaction) {
			moves.Set(tr, key(i), "where it went")
			if i%100 == 0 {
				text.Insert(tr, 0, "a😀", nil)
			}
		})
	}
	d.Transact(func(tr *crdt.Transaction) { others.Set(tr, "k", "v") })
	d.Transact(func(tr *crdt.Transaction) { others.Delete(tr, "k") })
	full := crdt.EncodeStateAsUpdateV1(d, nil)

	// Someone who has them all, and writes on without having heard of what comes next.
	away := crdt.New(crdt.WithClientID(9), crdt.WithGC(false))
	if err := crdt.ApplyUpdateV1(away, full, nil); err != nil {
		t.Fatal(err)
	}
	d.Transact(func(tr *crdt.Transaction) {
		for i := range many - 10 {
			moves.Delete(tr, key(i))
		}
	})
	all := crdt.EncodeStateAsUpdateV1(d, nil)
	one, err := Compact(all)
	if err != nil {
		t.Fatal(err)
	}
	if len(one) > 3000 {
		t.Errorf("%d bytes for %d notes, ten of them kept", len(one), many)
	}
	again, err := Compact(one)
	if err != nil || len(again) > len(one) {
		t.Errorf("merged again: %d bytes, not %d: %v", len(again), len(one), err)
	}

	had, theirs := away.StateVector(), away.GetMap(name)
	away.Transact(func(tr *crdt.Transaction) {
		theirs.Set(tr, "9:0", "one more")
		theirs.Delete(tr, key(3))
	})
	late := crdt.EncodeStateAsUpdateV1(away, had)
	want, err := Read(all)
	if err != nil {
		t.Fatal(err)
	}
	for how, updates := range map[string][][]byte{
		"merged, then late": {one, late},
		"late, then merged": {late, one},
		"over the old":      {all, one, late},
		"the old over it":   {one, all, late},
	} {
		got := crdt.New(crdt.WithClientID(1))
		for _, u := range updates {
			if err := crdt.ApplyUpdateV1(got, u, nil); err != nil {
				t.Fatalf("%s: %v", how, err)
			}
		}
		if waits(got) {
			t.Errorf("%s: something waits", how)
		}
		if n := len(got.GetMap(name).Keys()); n != 11 {
			t.Errorf("%s: %d notes, not 11", how, n)
		}
		if says := fromFragment(got.GetXmlFragment(Fragment)); !Equal(says, want) {
			t.Errorf("%s: %s, not %s", how, Canonical(says), Canonical(want))
		}
		if a, b := got.StateVector()[7], d.StateVector()[7]; a != b {
			t.Errorf("%s: heard of %d, not %d", how, a, b)
		}
	}
}
