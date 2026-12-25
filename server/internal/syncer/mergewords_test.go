package syncer

import (
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The same as in the app (web/src/lib/mergeWords.spec.ts).
func TestMergeWords(t *testing.T) {
	for _, c := range []struct {
		name, before, mine, theirs, want string
		clash                            bool
	}{
		{"nothing of mine", "a b", "a b", "a c", "a c", false},
		{"nothing of theirs", "a b", "a c", "a b", "a c", false},
		{"the same", "a", "a b", "a b", "a b", false},
		{"one goes on where the other did", "a", "a boat", "a boat at sea", "a boat at sea", false},
		{"an accent stays with its letter", "cafe", "cafe\u0301 open", "cafe late", "cafe\u0301 open late", false},
		{"no spaces between words", "海は青い", "海は青い。", "海はとても青い", "海はとても青い。", false},
		{"both took out", "a b c", "a c", "a b", "a ", false},
		{"other words for one", "a red boat", "a blue boat", "a green boat", "a green blue boat", true},
		{"taken out and changed", "a red boat", "a boat", "a green boat", "a green boat", false},
	} {
		got, clash := mergeWords(c.before, c.mine, c.theirs)
		if got != c.want || clash != c.clash {
			t.Errorf("%s: %q (clash %v), want %q (clash %v)", c.name, got, clash, c.want, c.clash)
		}
	}
}

// What someone types goes on from what they typed before it.
func TestMergeTyped(t *testing.T) {
	for _, c := range []struct {
		before, mine, theirs string
		own                  *[2]int
		want                 string
	}{
		{"Harbor tall", "Harbor tall ships", "Harbor tall deep", &[2]int{6, 11}, "Harbor tall ships deep"},
		{"Harbor tall", "Harbor tall ships", "Harbor tall deep", nil, "Harbor tall deep ships"},
		{"Harbor in plans", "Harbor in tplans", "Harbor in tall plans", &[2]int{7, 10}, "Harbor in t tall plans"},
		{"Harbor plans", "Harbor tplans", "Harbor dplans", &[2]int{0, 0}, "Harbor d tplans"},
		{"mud", "muddy", "", nil, "muddy"},
		{"Dry.", "Dry, sandy.", "Dry. Sun.", nil, "Dry, sandy. Sun."},
		{"red reds", "red", "red 🙂s", &[2]int{0, 3}, "red 🙂s"},
		{"a b", "a b c", "a b d", &[2]int{-5, 99}, "a b d c"},
	} {
		if got, _ := mergeTyped(c.before, c.mine, c.theirs, c.own); got != c.want {
			t.Errorf("%q, %q and %q: %q, want %q", c.before, c.mine, c.theirs, got, c.want)
		}
	}
}

// Words that only one of them has written are there once, whatever else was done.
func TestMergeWordsKeepsWhatEachWrote(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2)) //nolint:gosec // a test's
	for range 3000 {
		base := strings.Fields("the old boat lay over in the mud and said nothing")
		change := func(word string) string {
			list := append([]string{}, base...)
			for range r.IntN(3) {
				at := r.IntN(len(list))
				list = append(list[:at], list[at+1:]...)
			}
			at := r.IntN(len(list) + 1)
			return strings.Join(append(list[:at:at], append([]string{word}, list[at:]...)...), " ")
		}
		mine, theirs := change("mine"), change("theirs")
		got, _ := mergeWords(strings.Join(base, " "), mine, theirs)
		words := strings.Fields(got)
		count := map[string]int{}
		for _, w := range words {
			count[w]++
		}
		if count["mine"] != 1 || count["theirs"] != 1 {
			t.Fatalf("of %q and %q came %q", mine, theirs, got)
		}
	}
}

// The largest field takes no long time, however much of it is changed.
func TestMergeWordsOfLongTexts(t *testing.T) {
	text := func(word string) string { return strings.Repeat(word+" ", 20_000/(len(word)+1)) }
	start := time.Now()
	mergeWords(text("a"), text("b"), text("c"))
	mergeWords(strings.Repeat("a\n", 10_000), strings.Repeat("b\n", 10_000), strings.Repeat("c\n", 10_000))
	if took := time.Since(start); took > 2*time.Second {
		t.Errorf("it took %s", took)
	}
}

// One very long paragraph, changed near both its ends by one and in the middle
// by the other, is there once, with the word where it was put.
func TestMergeWordsOfALongParagraph(t *testing.T) {
	var words []string
	for i := range 900 {
		words = append(words, "w"+strconv.Itoa(i))
	}
	with := func(at int, word string) []string {
		return append(append(slices.Clone(words[:at]), word), words[at:]...)
	}
	mine := with(1, "first")
	mine = append(mine[:899], "last", mine[899], mine[900])
	got, _ := mergeWords(strings.Join(words, " "), strings.Join(mine, " "), strings.Join(with(450, "middle"), " "))
	want := append(append(slices.Clone(mine[:451]), "middle"), mine[451:]...)
	if got != strings.Join(want, " ") {
		t.Errorf("it came out with %d words, want %d", len(strings.Fields(got)), len(want))
	}
}
