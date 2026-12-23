package syncer

import (
	"regexp"
	"strings"
	"unicode"
)

// What Markdown holds besides words, as web/src/lib/book/words.ts takes it
// out; shared/word-vectors.json holds both to the same counts.
var (
	mdPicture = regexp.MustCompile(`!\[[^\]]*\]\([^)]*\)`)
	mdAddress = regexp.MustCompile(`\]\([^)]*\)`)
	mdComment = regexp.MustCompile(`(?s)<!--.*?-->`)
	mdTag     = regexp.MustCompile(`(?i)</?[a-z][^<>]*>`)
)

// countWords is how many words Markdown says: what is written, not the marks,
// addresses and tags around it. A word has a letter or digit in it; a dash
// between two joins none.
func countWords(md string) int {
	// Most texts have none of these, and looking for each in all of a book is
	// what would take the time.
	if strings.Contains(md, "](") {
		md = mdAddress.ReplaceAllString(mdPicture.ReplaceAllString(md, " "), "] ")
	}
	if strings.Contains(md, "<") {
		md = mdTag.ReplaceAllString(mdComment.ReplaceAllString(md, " "), "")
	}
	md = strings.ReplaceAll(md, "&nbsp;", " ")
	n, in := 0, false
	for _, r := range md {
		switch {
		case strings.ContainsRune("*_~`[]#>|\\", r):
			// A mark inside or around a word does not split it.
		case unicode.IsLetter(r) || unicode.IsNumber(r):
			if !in {
				n++
			}
			in = true
		case in && (unicode.IsMark(r) || strings.ContainsRune("'’.,:@/&+-", r)):
		default:
			in = false
		}
	}
	return n
}
