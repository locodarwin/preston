package asking

import (
	"strings"
	"unicode"

	"github.com/locodarwin/preston/server/internal/find"
)

// common are words that say little of what a question is about.
var common = func() map[string]bool {
	out := map[string]bool{}
	for w := range strings.FieldsSeq(`a about all am an and any are as at be been but by can could did do does for from
		get had has have how i if in into is it its just like many may me much my not of on or our out over say said she should
		so some tell than that the their them then there these they this to up us was we were what when where which who
		whom whose why will with would you your he her him his no yes`) {
		out[w] = true
	}
	return out
}()

// wordsOf are the words of a text, folded as search folds them.
func wordsOf(text string) []string {
	return strings.FieldsFunc(find.Fold(text), func(r rune) bool { return !unicode.In(r, unicode.L, unicode.N, unicode.M) })
}

// stem is the beginning that words of the same kind share, roughly: "leaks" and "leaking" are
// asked for as "leak".
func stem(w string) string {
	for _, end := range []string{"ing", "ies", "es", "ed", "s", "y"} {
		if s, ok := strings.CutSuffix(w, end); ok && len([]rune(s)) >= 3 {
			return s
		}
	}
	return w
}

// terms are the words that a question is about, each once.
func terms(question string) []string {
	var out, all []string
	seen := map[string]bool{}
	for _, w := range wordsOf(question) {
		w, small := stem(w), common[w]
		if seen[w] {
			continue
		}
		seen[w] = true
		if all = append(all, w); !small {
			out = append(out, w)
		}
	}
	if out == nil {
		out = all
	}
	return out[:min(len(out), 16)]
}

// about is the paragraph of a passage that shares the most with some words, or the first one
// with something in it. -1 is for a passage that is only a name.
func (p passage) about(words string) int {
	want := map[string]bool{}
	for _, t := range terms(words) {
		want[t] = true
	}
	best, most := -1, -1.0
	for i, x := range p.Paragraphs {
		shared := map[string]bool{}
		all := wordsOf(x.Text)
		for _, w := range all {
			if w = stem(w); want[w] {
				shared[w] = true
			}
		}
		// Of two that share as much, the one that says less besides, but not a bare heading.
		score := float64(len(shared)) - min(float64(len(all)), 500)/1000
		if len(all) < 4 {
			score -= 0.6
		}
		if best < 0 || score > most {
			best, most = i, score
		}
	}
	return best
}
