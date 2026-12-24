package asking

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// cleaner takes what a model writes, as it comes, and lets through words and nothing else:
// no pictures, no links and no marks of Markdown but lists. A number in brackets becomes a
// link where it is the number of a passage that was sent, and is left out where it is not.
// Notes can hold words that are meant to steer the model, so whatever it writes is taken for
// text that anyone may have written.
type cleaner struct {
	// passages is how many were sent. Without any, brackets are only brackets.
	passages int
	// known says whether an address is one that the notes themselves have.
	known func(address string) bool
	text  func(words string)
	link  func(passage int, claim string)

	buf string
	// space is what came between the last word and the next.
	space string
	// claim is what was said since the last link, or the sentence before it.
	claim strings.Builder
	// began is whether anything was let through, thinking whether what comes is a model
	// talking to itself, and dropped whether something was left out right before.
	began, thinking, dropped, cited bool
}

const (
	thinks, thought = "<think>", "</think>"
	// longestHeld is how much is held back at most to see what it becomes.
	longestHeld = 2000
)

var (
	citation = regexp.MustCompile(`^\^?(?i:passages?|notes?)? ?#?\d{1,3}(\s*(,|;|and|&|-|–)\s*#?\d{1,3})*$`)
	number   = regexp.MustCompile(`\d+`)
	address  = regexp.MustCompile(`(?i)([a-z][a-z0-9+.-]*://|www\.|(mailto|javascript|data|tel):[^\s])`)
)

// add takes more of what was written, and end says that was all.
func (c *cleaner) add(more string) { c.buf += more; c.work(false) }
func (c *cleaner) end()            { c.work(true) }

func (c *cleaner) work(final bool) {
	for c.buf != "" {
		if !c.step(final) {
			return
		}
	}
}

// step lets one word, space or bracket through, or says that more has to come first.
func (c *cleaner) step(final bool) bool {
	if c.thinking {
		_, rest, ended := strings.Cut(c.buf, thought)
		if !ended {
			// Its end may be cut in two.
			c.buf = c.buf[max(0, len(c.buf)-len(thought)):]
			if final {
				c.buf = ""
			}
			return false
		}
		c.buf, c.thinking = rest, false
		return true
	}
	if !c.began {
		c.buf = strings.TrimLeftFunc(c.buf, unicode.IsSpace)
		if strings.HasPrefix(c.buf, thinks) {
			c.thinking = true
			return true
		}
		if c.buf == "" || !final && strings.HasPrefix(thinks, c.buf) {
			return false
		}
	}
	if n := len(c.buf) - len(strings.TrimLeftFunc(c.buf, unicode.IsSpace)); n > 0 {
		if n == len(c.buf) && !final {
			return false
		}
		c.space += c.buf[:n]
		c.buf = c.buf[n:]
		return true
	}
	held := !final && len(c.buf) < longestHeld
	if picture := strings.HasPrefix(c.buf, "!["); picture || c.buf[0] == '[' {
		return c.bracket(picture, held)
	}
	if held && c.buf == "!" {
		return false
	}
	// A word, up to the next space or bracket.
	at := strings.IndexFunc(c.buf, func(r rune) bool { return unicode.IsSpace(r) || r == '[' })
	if at < 0 {
		if held {
			return false
		}
		at = len(c.buf)
	}
	word := c.buf[:at]
	if at > 1 && at < len(c.buf) && c.buf[at] == '[' && word[at-1] == '!' {
		at, word = at-1, word[:at-1]
	}
	c.buf = c.buf[at:]
	c.word(word)
	return true
}

// bracket is [something], with an address after it when it is a link or a picture.
func (c *cleaner) bracket(picture, held bool) bool {
	open := 0
	if picture {
		open = 1
	}
	shut := matching(c.buf[open:], '[', ']')
	if shut < 0 {
		if held && !strings.Contains(c.buf, "\n\n") {
			return false
		}
		c.buf = c.buf[open+1:]
		c.word("[")
		return true
	}
	shut += open
	inner, rest := c.buf[open+1:shut], c.buf[shut+1:]
	if rest == "" && held {
		return false
	}
	isLink := strings.HasPrefix(rest, "(")
	if isLink {
		end := matching(rest, '(', ')')
		if end < 0 {
			if held && !strings.Contains(rest, "\n") {
				return false
			}
			// It never ends: up to the next space.
			end = strings.IndexFunc(rest, unicode.IsSpace)
			if end < 0 {
				end = len(rest)
			}
			rest = rest[end:]
		} else {
			rest = rest[end+1:]
		}
	}
	switch {
	case picture:
		c.buf, c.dropped = rest, true
	case c.passages > 0 && citation.MatchString(strings.TrimSpace(inner)):
		c.buf, c.dropped = rest, true
		claim := c.claim.String()
		for _, n := range number.FindAllString(inner, -1) {
			if at, _ := strconv.Atoi(n); at >= 1 && at <= c.passages {
				c.link(at, claim)
				c.cited = true
			}
		}
	case isLink || strings.HasPrefix(inner, "["):
		// Its words, and in them there may be the same again.
		c.buf = strings.Trim(inner, "[]") + rest
	default:
		// As it is, and what is in it looked at like the rest.
		c.buf = inner + "]" + rest
		c.word("[")
		c.space = ""
	}
	return true
}

// matching is where a bracket that a text begins with is closed, or -1.
func matching(s string, open, shut byte) int {
	depth := 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case open:
			depth++
		case shut:
			if depth--; depth == 0 {
				return i
			}
		}
	}
	return -1
}

// word lets a word through, without its marks.
func (c *cleaner) word(w string) {
	startsLine := !c.began || strings.Contains(c.space, "\n")
	if address.MatchString(w) && (c.known == nil || !c.known(strings.Trim(w, `.,;:!?()<>"'*_`+"`"))) {
		c.dropped = true
		return
	}
	w = strings.NewReplacer("**", "", "__", "", "`", "").Replace(w)
	if startsLine {
		if strings.Trim(w, "#") == "" || strings.Trim(w, ">") == "" {
			// A heading or a quote. What follows is still at the start of its line.
			return
		}
		if w == "*" || w == "+" || w == "•" {
			w = "-"
		}
	}
	if w == "" {
		return
	}
	first, _ := utf8.DecodeRuneInString(w)
	space := c.space
	if !c.began || c.dropped && strings.ContainsRune(".,;:!?)", first) {
		space = ""
	}
	if n := strings.Count(space, "\n"); n > 0 {
		space = strings.Repeat("\n", min(n, 2))
	} else if space != "" {
		space = " "
	}
	c.space, c.began, c.dropped = "", true, false
	// What a link is for is the sentence it stands after.
	if c.cited && !strings.ContainsRune(".,;:!?)", first) {
		c.claim.Reset()
		c.cited = false
	}
	c.claim.WriteString(space + w)
	c.text(space + w)
}
