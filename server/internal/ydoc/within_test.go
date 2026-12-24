package ydoc

import (
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/reearth/ygo/crdt"
)

// typed is an update that puts words at a place in a paragraph's text, as someone typing there does.
func typed(t *testing.T, base [][]byte, block, at int, words string, client uint64) []byte {
	t.Helper()
	d, err := load(client, false, base...)
	if err != nil {
		t.Fatal(err)
	}
	el := d.GetXmlFragment(Fragment).Children()[block].(*crdt.YXmlElement)
	for {
		if text, ok := el.Children()[0].(*crdt.YXmlText); ok {
			var out []byte
			stop := d.OnUpdate(func(u []byte, _ any) { out = u })
			defer stop()
			d.Transact(func(txn *crdt.Transaction) { text.Insert(txn, at, words, nil) })
			return out
		}
		el = el.Children()[len(el.Children())-1].(*crdt.YXmlElement)
	}
}

// What someone types in a block while a write changes other words of it stays.
func TestAWriteInABlockKeepsWhatIsTypedThere(t *testing.T) {
	for _, c := range []struct {
		name, was, is string
		block, at     int
		typed, want   string
	}{
		{"another word", "Buy cedar boards today.", "Buy oak boards today.", 0, 23, " Ask Ann.", "Buy oak boards today. Ask Ann."},
		{"marks", "Buy **cedar** boards.", "Buy **oak** *boards*.", 0, 17, " Now.", "Buy **oak** *boards*. Now."},
		{"a line of a list", "- milk\n- eggs", "- milk\n- bread\n- eggs", 0, 4, " (12)", "- milk\n- bread\n- eggs (12)"},
		{"more at the end", "One.", "One.\n\nTwo.", 0, 4, " And.", "One. And.\n\nTwo."},
		{"past 16 bits", "The 🌊 tide is high.", "The 🌊 tide is low.", 0, 6, " big", "The 🌊 big tide is low."},
	} {
		t.Run(c.name, func(t *testing.T) {
			base, err := Replace(nil, Parse(c.was), 7)
			if err != nil {
				t.Fatal(err)
			}
			mine := typed(t, [][]byte{base}, c.block, c.at, c.typed, 11)
			theirs, err := Replace([][]byte{base}, Parse(c.is), 9)
			if err != nil {
				t.Fatal(err)
			}
			doc, err := Read(base, mine, theirs)
			if err != nil {
				t.Fatal(err)
			}
			if got := strings.TrimSpace(Markdown(doc)); got != c.want {
				t.Errorf("got %q, want %q", got, c.want)
			}
		})
	}
}

// Whatever a text becomes, it says exactly that, and going into its blocks was enough for it.
func TestAWriteSaysWhatWasWritten(t *testing.T) {
	parts := []string{"Buy cedar boards.", "Buy **cedar** boards", "# Tide", "- milk\n- eggs", "- eggs\n  - brown\n- milk", "> [!NOTE]\n> High water",
		"| A | B |\n| --- | --- |\n| one | two |", "```\ncode here\n```", "1. first\n2. second", "- [ ] ask Ann\n- [x] ask Ben", "*Buy* [boards](https://example.com) 🌊", "Buy\\\nboards"}
	r := rand.New(rand.NewPCG(1, 2))
	some := func() string {
		var out []string
		for range r.IntN(6) {
			out = append(out, parts[r.IntN(len(parts))])
		}
		return strings.Join(out, "\n\n")
	}
	for i := range 400 {
		a, b := some(), some()
		base, err := Replace(nil, Parse(a), 7)
		if err != nil {
			t.Fatal(err)
		}
		all := [][]byte{base}
		if base == nil {
			all = nil
		}
		u, err := Replace(all, Parse(b), 9)
		if err != nil {
			t.Fatal(err)
		}
		if u != nil {
			all = append(all, u)
		}
		got, err := Read(all...)
		if err != nil {
			t.Fatal(err)
		}
		if !Equal(got, Parse(b)) {
			t.Fatalf("%d: %q became %q, not %q", i, a, Markdown(got), b)
		}
	}
}
