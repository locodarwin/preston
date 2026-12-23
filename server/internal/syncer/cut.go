package syncer

import (
	"iter"
	"unicode"
	"unicode/utf8"
)

// What makes a change to a text a sharp cut: it takes out cutChars
// characters' worth of words, or cutLeast where that is one part in
// cutShare of the text.
const (
	cutChars = 1_000
	cutLeast = 40
	cutShare = 4
)

// isCut is whether much of what was says is nowhere in now, as when someone
// selects a whole scene and types over it. Words that only moved are not
// gone, and neither is a paragraph for having been typed in.
func isCut(was, now string) bool {
	all := utf8.RuneCountInString(was)
	was, now = differing(was, now)
	if utf8.RuneCountInString(was) < cutLeast {
		return false
	}
	left := map[string]int{}
	for w := range words(now) {
		left[w]++
	}
	gone := 0
	for w := range words(was) {
		if left[w] > 0 {
			left[w]--
		} else {
			gone += utf8.RuneCountInString(w)
		}
	}
	return gone >= cutChars || gone >= cutLeast && gone*cutShare >= all
}

// differing is two texts without what both begin and end with, which for
// most edits is nearly all of them.
func differing(a, b string) (string, string) {
	inside := func(s string, i int) bool { return i < len(s) && !utf8.RuneStart(s[i]) }
	n := 0
	for n < len(a) && n < len(b) && a[n] == b[n] {
		n++
	}
	for inside(a, n) || inside(b, n) {
		n--
	}
	a, b = a[n:], b[n:]
	n = 0
	for n < len(a) && n < len(b) && a[len(a)-1-n] == b[len(b)-1-n] {
		n++
	}
	for inside(a, len(a)-n) || inside(b, len(b)-n) {
		n--
	}
	return a[:len(a)-n], b[:len(b)-n]
}

// words are a text's words, and each character by itself in a script that
// puts no spaces between them.
func words(s string) iter.Seq[string] {
	return func(yield func(string) bool) {
		from := -1
		for i, r := range s {
			alone := unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai, unicode.Lao, unicode.Khmer, unicode.Myanmar)
			if !alone && (unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r)) {
				if from < 0 {
					from = i
				}
				continue
			}
			if from >= 0 && !yield(s[from:i]) {
				return
			}
			from = -1
			if alone && !yield(s[i:i+utf8.RuneLen(r)]) {
				return
			}
		}
		if from >= 0 {
			yield(s[from:])
		}
	}
}
