// Package find is search as the app does it on a device (web/src/lib/find):
// what someone typed, read as what is asked; a note, read as the words it says;
// and which notes that finds, in which order. The two go step for step, and
// shared/search-vectors.json holds them to the same answers.
package find

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// dropped is what words are compared without: the accents of Latin, Greek and
// Cyrillic letters, the marks that Hebrew and Arabic can do without, and what
// can't be seen. Not the vowel signs of Hindi or Thai nor the marks of Japanese,
// without which it is another word.
var dropped = &unicode.RangeTable{R16: []unicode.Range16{
	{0x00ad, 0x00ad, 1}, {0x0300, 0x036f, 1}, {0x0591, 0x05bd, 1}, {0x05bf, 0x05bf, 1}, {0x05c1, 0x05c2, 1}, {0x05c4, 0x05c5, 1},
	{0x05c7, 0x05c7, 1}, {0x0610, 0x061a, 1}, {0x0640, 0x0640, 1}, {0x064b, 0x065f, 1}, {0x0670, 0x0670, 1}, {0x06d6, 0x06dc, 1},
	{0x06df, 0x06e4, 1}, {0x06e7, 0x06e8, 1}, {0x06ea, 0x06ed, 1}, {0x200b, 0x200f, 1}, {0x2060, 0x2060, 1}, {0xfe0e, 0xfe0f, 1},
}, LatinOffset: 1}

var instead = map[rune]string{
	'ß': "ss", 'æ': "ae", 'œ': "oe", 'ø': "o", 'ł': "l", 'đ': "d", 'ð': "d", 'þ': "th", 'ħ': "h", 'ŧ': "t",
	'‘': "'", '’': "'", '‚': "'", '‛': "'", '′': "'", '“': `"`, '”': `"`, '„': `"`, '‟': `"`, '″': `"`,
	'‐': "-", '‑': "-", '‒': "-", '–': "-", '—': "-", '―': "-", '−': "-", '…': "...",
}

// Fold is a text as it is compared: without regard to case (as tags are),
// accents and the many ways to write a quote or a dash.
func Fold(text string) string {
	if isASCII(text) {
		return strings.ToLower(text)
	}
	var b strings.Builder
	b.Grow(len(text))
	for _, r := range norm.NFD.String(text) {
		if unicode.Is(dropped, r) {
			continue
		}
		r = unicode.ToLower(unicode.ToUpper(r))
		if s, ok := instead[r]; ok {
			b.WriteString(s)
		} else {
			b.WriteRune(r)
		}
	}
	return norm.NFC.String(b.String())
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

// startsWord says whether a word starts at a place of a folded text: no letter
// or digit is right before it.
func startsWord(text string, at int) bool {
	if at == 0 {
		return true
	}
	r, _ := utf8.DecodeLastRuneInString(text[:at])
	return !unicode.In(r, unicode.L, unicode.N, unicode.M)
}

// placeIn says whether folded words are in a folded text: 2 where one starts
// with them, 1 only inside another, else 0.
func placeIn(text, words string) int {
	found := 0
	for from := 0; ; {
		at := strings.Index(text[from:], words)
		if at < 0 {
			return found
		}
		if startsWord(text, from+at) {
			return 2
		}
		found = 1
		_, size := utf8.DecodeRuneInString(text[from+at:])
		from += at + size
	}
}
