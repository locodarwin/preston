package find

import (
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/notename"
)

// Term is a part of what someone typed: words, or an operator and its value.
type Term struct {
	Op    string `json:"op"` // words, tag, in, by, after or before
	Value string `json:"value"`
	Not   bool   `json:"not"`
}

// MaxQuery is the most characters of a search.
const MaxQuery = 500

const quotes = `"“”„`

var operator = regexp.MustCompile(`^(?i:tag|in|by|after|before):`)

func isBlank(r rune) bool { return notename.Squeeze("x"+string(r)+"x") == "x x" }

// Parse reads what someone typed to search: words, "exact words", and tag:, in:,
// by:, after: and before:, each with - before it for what is not wanted. Whatever
// is none of them is words, so nothing typed is an error.
func Parse(text string) []Term {
	out := []Term{}
	// quoted is what is quoted from here on, up to the next quote or the end.
	quoted := func() string {
		_, size := utf8.DecodeRuneInString(text)
		value, end := text[size:], strings.IndexAny(text[size:], quotes)
		if end < 0 {
			text = ""
			return notename.Squeeze(value)
		}
		_, quote := utf8.DecodeRuneInString(value[end:])
		text = value[end+quote:]
		return notename.Squeeze(value[:end])
	}
	word := func() string {
		end := strings.IndexFunc(text, isBlank)
		if end < 0 {
			end = len(text)
		}
		value := text[:end]
		text = text[end:]
		return value
	}
	startsQuote := func() bool { return strings.IndexAny(text, quotes) == 0 }
	for {
		text = strings.TrimLeftFunc(text, isBlank)
		if text == "" {
			return out
		}
		not := false
		if rest, minus := strings.CutPrefix(text, "-"); minus && rest != "" && rest[0] != '-' && strings.IndexFunc(rest, isBlank) != 0 {
			not, text = true, rest
		}
		add := func(op, value string) {
			if value != "" && (op != "words" || value != "-") {
				out = append(out, Term{Op: op, Value: value, Not: not})
			}
		}
		if startsQuote() {
			add("words", quoted())
			continue
		}
		written := operator.FindString(text)
		if written == "" {
			add("words", word())
			continue
		}
		op := strings.ToLower(strings.TrimSuffix(written, ":"))
		text = text[len(written):]
		value := ""
		if startsQuote() {
			value = quoted()
		} else {
			value = word()
		}
		switch {
		case op == "tag":
			add(op, strings.TrimRight(strings.TrimLeft(value, "#"), "/"))
		case (op == "after" || op == "before") && value != "" && !IsDay(value):
			add("words", written+value)
		default:
			add(op, value)
		}
	}
}

// IsDay says whether a text is a day there is, as 2026-01-31.
func IsDay(text string) bool {
	t, err := time.Parse(time.DateOnly, text)
	return err == nil && t.Year() > 0
}
