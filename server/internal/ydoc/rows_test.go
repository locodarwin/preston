package ydoc

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"unicode/utf8"

	"github.com/reearth/ygo/crdt"
)

// rowsCase is a document that several people wrote, as its rows, and what the
// app shows of it. web/src/lib/sync/serverRows.spec.ts writes them.
type rowsCase struct {
	Name    string   `json:"name"`
	Damaged bool     `json:"damaged"`
	First   []string `json:"first"`
	Late    []string `json:"late"`
	Shows   struct {
		First json.RawMessage `json:"first"`
		All   json.RawMessage `json:"all"`
		// Whether something in them builds on what is in none of them.
		FirstWaits bool `json:"firstWaits"`
		Waits      bool `json:"waits"`
	} `json:"shows"`
}

// rowsBack is what the server made of one, for the app to read.
type rowsBack struct {
	Name  string `json:"name"`
	Taken []int  `json:"taken"`
	Text  *Node  `json:"text"`
	First []byte `json:"first"`
	All   []byte `json:"all"`
}

// A document's rows come in no order: those of one push have one time, and
// their IDs are random. Yjs can then leave words waiting for good, though all
// that they wait for is there. What the server reads, and the one row
// it makes of many before it deletes them, must have every word all the same,
// and what is bold.
func TestRowsInAnyOrder(t *testing.T) {
	path := os.Getenv("PRESTON_ROWS")
	if path == "" {
		_, file, _, _ := runtime.Caller(0)
		path = filepath.Join(filepath.Dir(file), "../../../shared/row-vectors.json")
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	var back *bufio.Writer
	if to := os.Getenv("PRESTON_ROWS_BACK"); to != "" {
		w, err := os.Create(to)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = w.Close() }()
		back = bufio.NewWriter(w)
		defer func() { _ = back.Flush() }()
	}
	r := rand.New(rand.NewPCG(1, 2))
	count, damaged, waiting := 0, 0, 0
	check := func(c rowsCase) {
		count++
		if c.Damaged {
			damaged++
		} else if c.Shows.Waits {
			waiting++
		}
		out := holdRows(t, r, c)
		if back == nil {
			return
		}
		b, err := json.Marshal(out)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = back.Write(append(b, '\n'))
	}
	// One list of them, or one on each line for a long run.
	in := bufio.NewReaderSize(f, 1<<20)
	d := json.NewDecoder(in)
	if first, _ := in.Peek(1); bytes.Equal(first, []byte("[")) {
		var all []rowsCase
		if err := d.Decode(&all); err != nil {
			t.Fatal(err)
		}
		for _, c := range all {
			check(c)
		}
	} else {
		for d.More() {
			var c rowsCase
			if err := d.Decode(&c); err != nil {
				t.Fatal(err)
			}
			check(c)
		}
	}
	if count == 0 {
		t.Fatal("no cases")
	}
	t.Logf("%d histories, %d with damaged rows, %d healthy ones that wait for more", count, damaged, waiting)
}

func holdRows(t *testing.T, r *rand.Rand, c rowsCase) rowsBack {
	t.Helper()
	out := rowsBack{Name: c.Name, Taken: []int{}}
	var first, all [][]byte
	for i, data := range append(append([]string{}, c.First...), c.Late...) {
		b, err := base64.StdEncoding.DecodeString(data)
		// A row that can't be read is refused when it is sent.
		if err != nil || len(b) == 0 || Check(b) != nil {
			if !c.Damaged {
				t.Errorf("%s: row %d refused: %v", c.Name, i, err)
			}
			continue
		}
		out.Taken = append(out.Taken, i)
		all = append(all, b)
		if i < len(c.First) {
			first = append(first, b)
		}
	}
	read := func(how string, updates ...[]byte) *Node {
		got, err := Read(updates...)
		if err != nil {
			t.Errorf("%s: %s: %v", c.Name, how, err)
			return Doc()
		}
		return got
	}
	one := func(how string, updates [][]byte) []byte {
		u, err := Compact(updates...)
		if errors.Is(err, ErrLoses) && c.Damaged {
			// Its rows stay as they are.
			return nil
		}
		if err != nil {
			t.Errorf("%s: %s: %v", c.Name, how, err)
		}
		return u
	}
	out.Text = read("all", all...)
	out.First, out.All = one("the first made one", first), one("all made one", all)
	if c.Damaged {
		// What each side makes of the damage is its own. But nothing that could be read
		// row by row is left out, and one row is made of them only if it says the same.
		d := crdt.New(crdt.WithClientID(1), crdt.WithGC(false))
		for _, u := range all {
			if err := crdt.ApplyUpdateV1(d, u, nil); err != nil {
				t.Errorf("%s: %v", c.Name, err)
			}
		}
		// Where one of two rows with the same letters is damaged, either may be taken,
		// but not one that leaves others waiting.
		if by := fromFragment(d.GetXmlFragment(Fragment)); letters(out.Text) < letters(by) && (!overlap(t, all) || leavesWaiting(t, all)) {
			t.Errorf("%s: read %q, and row by row %q", c.Name, wordsOf(out.Text), wordsOf(by))
		}
		if out.All == nil {
			return out
		}
		if got := read("made one", out.All); wordsOf(got) != wordsOf(out.Text) {
			t.Errorf("%s: made one: read %q, not %q", c.Name, wordsOf(got), wordsOf(out.Text))
		}
		return out
	}
	holds := func(how string, got *Node, want *Node) {
		if !Equal(got, want) {
			t.Errorf("%s: %s\n read %s\n not  %s", c.Name, how, Canonical(got), Canonical(want))
		}
	}
	wantFirst, want := parsed(t, c.Shows.First), parsed(t, c.Shows.All)
	holds("the first", read("the first", first...), wantFirst)
	holds("the first, made one", read("the first, made one", out.First), wantFirst)
	holds("all", out.Text, want)
	for range 3 {
		mixed := append([][]byte{}, all...)
		r.Shuffle(len(mixed), func(i, j int) { mixed[i], mixed[j] = mixed[j], mixed[i] })
		holds("in another order", read("in another order", mixed...), want)
		holds("made one in another order", read("made one", one("made one", mixed)), want)
	}
	merged, err := Merge(all...)
	if err != nil {
		t.Errorf("%s: merge: %v", c.Name, err)
	}
	holds("merged", read("merged", merged), want)
	// Made one while some had not come, which then do, before it and after.
	late := all[len(first):]
	for how, updates := range map[string][][]byte{
		"the first made one, then the rest": append([][]byte{out.First}, late...),
		"the rest, then the first made one": append(append([][]byte{}, late...), out.First),
	} {
		got := read(how, updates...)
		if !c.Shows.FirstWaits {
			holds(how, got, want)
		} else if wordsOf(got) != wordsOf(want) {
			// Rows that build on what is not there are refused, so this is not met. Were
			// it, bold or italic could be lost by it, and no word.
			t.Errorf("%s: %s: read %q, not %q", c.Name, how, wordsOf(got), wordsOf(want))
		}
	}
	if c.Shows.Waits || len(all) == 0 {
		return out
	}
	// Each as the row that has just come: nothing is missing, so none is refused.
	for i := range all {
		others := append(append([][]byte{}, all[:i]...), all[i+1:]...)
		got, err := ReadAdding(others, all[i])
		if err != nil {
			t.Errorf("%s: row %d last: %v", c.Name, i, err)
			continue
		}
		holds("one of them last", got, want)
	}
	// A restore, or a write of Markdown, changes what it is told to and no more.
	next := *want
	next.Content = append(append([]*Node{}, want.Content...), &Node{Type: "paragraph", Content: []*Node{{Type: "text", Text: "Put back."}}})
	added, err := Replace(all, &next, 4_000_000_001)
	if err != nil {
		t.Errorf("%s: replace: %v", c.Name, err)
	}
	holds("with a paragraph put in", read("put in", append([][]byte{added}, all...)...), &next)
	return out
}

// wordsOf is a document's words, and what holds them, without how they look.
func wordsOf(n *Node) string {
	if n.IsText() {
		return n.Text
	}
	out := "<" + n.Type + ">"
	for _, k := range n.Content {
		out += wordsOf(k)
	}
	return out + "</>"
}

// leavesWaiting says whether something waits once the updates have gone in as one.
func leavesWaiting(t *testing.T, updates [][]byte) bool {
	t.Helper()
	one, err := Merge(updates...)
	if err != nil {
		t.Fatal(err)
	}
	d := crdt.New()
	if err := crdt.ApplyUpdateV1(d, one, nil); err != nil {
		t.Fatal(err)
	}
	return waits(d)
}

// overlap says whether two of the updates have the same letters.
func overlap(t *testing.T, updates [][]byte) bool {
	t.Helper()
	had := crdt.NewIDSet()
	for _, u := range updates {
		ids, err := crdt.ContentIDsFromUpdateV1(u)
		if err != nil {
			t.Fatal(err)
		}
		if !crdt.IntersectIDSets(had, ids.Inserts).IsEmpty() {
			return true
		}
		had = crdt.MergeIDSets(had, ids.Inserts)
	}
	return false
}

func letters(n *Node) int {
	c := utf8.RuneCountInString(n.Text)
	for _, k := range n.Content {
		c += letters(k)
	}
	return c
}

func parsed(t *testing.T, raw json.RawMessage) *Node {
	t.Helper()
	n, err := ParseJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	return n
}
