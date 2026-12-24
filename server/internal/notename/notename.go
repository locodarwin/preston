// Package notename says what a note without a title is called: the first line
// of its text that has words, as they read without their Markdown. Nothing
// stores the name, so it is never out of date and never merges. The app works
// it out the same way (web/src/lib/noteName.ts), step for step, and
// shared/name-vectors.json holds the two to the same answers.
package notename

import (
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Untitled is what a note with neither a title nor words is shown as. It is
// not its name: Of says "" for one.
const Untitled = "Untitled note"

const (
	// maxName is the longest name made from text, in characters.
	maxName = 80
	// minCut is the shortest a name is cut to for the sake of ending at a word.
	minCut = 40
	// maxLine is how much of a line is read for a name, and how far off a
	// bracket or a run of backticks is closed.
	maxLine = 4000
	// maxDeep is how many brackets inside one another are looked through.
	maxDeep = 32
	// marks are what a line has to hold to read otherwise than it is written.
	marks = "\\`<&![*_~|"
)

var (
	rule      = regexp.MustCompile(`^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$`)
	container = regexp.MustCompile(`^[ \t]*(?:>|(?:[-*+]|[0-9]{1,9}[.)])(?:[ \t]+|$))`)
	fence     = regexp.MustCompile("^[ \t]*(`{3,}[^`]*|~{3,}.*)$")
	fenceEnd  = regexp.MustCompile("^[ \t>]*(`{3,}|~{3,})[ \t]*$")
	checkbox  = regexp.MustCompile(`^[ \t]*\[[ xX]\](?:[ \t]+|$)`)
	callout   = regexp.MustCompile(`^[ \t]*\[![A-Za-z]+\][+-]?`)
	heading   = regexp.MustCompile(`^[ \t]*#{1,6}(?:[ \t]+|$)`)
	tableRule = regexp.MustCompile(`^[ \t|:-]*$`)
	tag       = regexp.MustCompile(`^</?([A-Za-z][A-Za-z0-9-]*)(?:[ \t/][^<>]*)?>`)
	autolink  = regexp.MustCompile(`^<([A-Za-z][A-Za-z0-9+.-]*:[^ \t<>]*)>`)
	entity    = regexp.MustCompile(`^&(amp|lt|gt|quot|apos|nbsp|#[0-9]{1,7});`)
	entities  = map[string]string{"amp": "&", "lt": "<", "gt": ">", "quot": `"`, "apos": "'", "nbsp": " "}
)

// Of is what a note is called: its title, or without one the first line of
// its text with words in it, 80 characters of it at most. It is empty for a
// note with neither, which is shown as Untitled.
func Of(title, body string) string {
	if name := Squeeze(title); name != "" {
		return name
	}
	name := ""
	Lines(body, maxLine, false, false, func(words string) bool {
		name = Squeeze(words)
		return name == ""
	})
	return cut(name)
}

// Titled is a note's title, or for a daily note without one its day.
func Titled(title, day string) string {
	if day == "" || Squeeze(title) != "" {
		return title
	}
	if names := OfDay(day); len(names) > 0 {
		return names[0]
	}
	return ""
}

// OfDay is a day such as 2026-12-22 as the app writes it with its year, with the month
// first, with the day first and as it is, and last the date alone, which a link to it says
// where the app is read in another language.
func OfDay(day string) []string {
	t, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return nil
	}
	return []string{t.Format("Monday, January 2, 2006"), t.Format("Monday 2 January 2006"), t.Format("Monday, 2 January 2006"), t.Format("Monday, 2006-01-02"), day}
}

// Lines hands over the lines of a Markdown text one by one as they read
// (plain), for as long as see says so. Those of a block of code only for code,
// as they are, and the first most characters of each, if that is not 0. A line that a
// backslash breaks is one with the next, with a space between, for whole.
func Lines(body string, most int, code, whole bool, see func(words string) bool) {
	inFence, inComment := "", false
	// The broken line so far.
	var held []byte
	tell := func(words string) bool {
		if len(held) > 0 {
			words, held = string(held)+words, held[:0]
		}
		return see(words)
	}
	for body != "" {
		line := body
		if at := strings.IndexAny(body, "\r\n"); at >= 0 {
			line, body = body[:at], strings.TrimPrefix(body[at:], "\r")
			body = strings.TrimPrefix(body, "\n")
		} else {
			body = ""
		}
		if most > 0 {
			line = first(line, most)
		}
		if inFence != "" {
			if m := fenceEnd.FindStringSubmatch(line); m != nil && m[1][0] == inFence[0] && len(m[1]) >= len(inFence) {
				inFence = ""
			} else if code && !see(line) {
				return
			}
			continue
		}
		if inComment {
			_, rest, ended := strings.Cut(line, "-->")
			if !ended {
				continue
			}
			line, inComment = rest, false
		}
		// The marks a line begins with are looked for in the start of a long one only.
		start := first(line, maxLine)
		rest := line[len(start):]
		for {
			if rule.MatchString(start) {
				start = ""
				break
			}
			m := container.FindString(start)
			if m == "" {
				break
			}
			start = start[len(m):]
		}
		if m := fence.FindStringSubmatch(start); m != nil {
			inFence = m[1][:len(m[1])-len(strings.TrimLeft(m[1], m[1][:1]))]
			if len(held) > 0 && !tell("") {
				return
			}
			continue
		}
		start = start[len(checkbox.FindString(start)):]
		start = start[len(callout.FindString(start)):]
		if m := heading.FindString(start); m != "" {
			line = withoutEnd(start[len(m):] + rest)
		} else {
			line = start + rest
		}
		if tableRule.MatchString(line) && strings.Contains(line, "|") {
			continue
		}
		// Not a backslash of the text's own, which has another before it.
		broken := (len(line)-len(strings.TrimRight(line, `\`)))%2 == 1
		if broken {
			line = line[:len(line)-1]
		}
		var words string
		words, inComment = plain(line, strings.HasPrefix(strings.TrimLeft(line, " \t"), "|"))
		if broken && whole && !inComment {
			held = append(append(held, words...), ' ')
		} else if !tell(words) {
			return
		}
	}
	if len(held) > 0 {
		tell("")
	}
}

// withoutEnd is a heading without the signs it may end with.
func withoutEnd(line string) string {
	text := strings.TrimRight(line, " \t")
	before := strings.TrimRight(text, "#")
	if head := strings.TrimRight(before, " \t"); before != text && head != before {
		return head
	}
	return line
}

// Shown is Of, or Untitled when there is nothing to call it by.
func Shown(title, body string) string {
	if name := Of(title, body); name != "" {
		return name
	}
	return Untitled
}

// plain is a line of Markdown as it reads: no marks, links as their words,
// no images, and in a row of a table a space between cells. open is true when
// a comment starts in it that does not end in it.
func plain(line string, row bool) (words string, open bool) {
	if !strings.ContainsAny(line, marks) {
		return line, false
	}
	var b strings.Builder
	for line != "" {
		switch c := line[0]; {
		case c == '\\' && len(line) > 1 && punctuation(line[1]):
			b.WriteByte(line[1])
			line = line[2:]
		case c == '`':
			run := line[:len(line)-len(strings.TrimLeft(line, "`"))]
			line = line[len(run):]
			if end := closing(line, run); end >= 0 {
				code := line[:end]
				if row {
					// How the line between two cells is told from one in the code.
					code = strings.ReplaceAll(code, `\|`, "|")
				}
				b.WriteString(code)
				line = line[end+len(run):]
			} else {
				b.WriteString(run)
			}
		case strings.HasPrefix(line, "<!--"):
			_, rest, ended := strings.Cut(line[4:], "-->")
			if !ended {
				return b.String(), true
			}
			line = rest
		case c == '<':
			if m := autolink.FindStringSubmatch(line); m != nil {
				b.WriteString(m[1])
				line = line[len(m[0]):]
			} else if m := tag.FindStringSubmatch(line); m != nil {
				if strings.EqualFold(m[1], "br") {
					b.WriteByte(' ')
				}
				line = line[len(m[0]):]
			} else {
				b.WriteByte('<')
				line = line[1:]
			}
		case c == '&':
			m := entity.FindStringSubmatch(line)
			if m == nil {
				b.WriteByte('&')
				line = line[1:]
				break
			}
			if m[1][0] == '#' {
				n, _ := strconv.Atoi(m[1][1:])
				if n == 0 || !utf8.ValidRune(rune(n)) {
					n = utf8.RuneError
				}
				b.WriteRune(rune(n))
			} else {
				b.WriteString(entities[m[1]])
			}
			line = line[len(m[0]):]
		case strings.HasPrefix(line, "!["):
			if _, rest, ok := link(line[1:]); ok {
				line = rest
			} else {
				b.WriteByte('!')
				line = line[1:]
			}
		case c == '[':
			if label, rest, ok := link(line); ok {
				inside, _ := plain(label, false)
				b.WriteString(inside)
				line = rest
			} else {
				b.WriteByte('[')
				line = line[1:]
			}
		case c == '*' || c == '_':
			line = line[1:]
		case strings.HasPrefix(line, "~~"):
			line = line[2:]
		case c == '|' && row:
			b.WriteByte(' ')
			line = line[1:]
		default:
			// All of it that is no mark.
			n := strings.IndexAny(line[1:], marks) + 1
			if n == 0 {
				n = len(line)
			}
			b.WriteString(line[:n])
			line = line[n:]
		}
	}
	return b.String(), false
}

// link splits a line that starts with [ into a link's words and what comes
// after the link, if it is one: [words](address).
func link(line string) (label, rest string, ok bool) {
	end := balanced(line, '[', ']')
	if end < 0 || end+1 >= len(line) || line[end+1] != '(' {
		return "", "", false
	}
	address := line[end+1:]
	shut := balanced(address, '(', ')')
	if shut < 0 {
		return "", "", false
	}
	return line[1:end], address[shut+1:], true
}

// balanced is where the bracket a line starts with is closed, or -1.
func balanced(line string, open, shut byte) int {
	depth := 0
	for i, left := 0, maxLine; i < len(line) && left > 0; i++ {
		if utf8.RuneStart(line[i]) {
			left--
		}
		switch line[i] {
		case '\\':
			i++
		case open:
			if depth++; depth > maxDeep {
				return -1
			}
		case shut:
			if depth--; depth == 0 {
				return i
			}
		}
	}
	return -1
}

// closing is where a run of just as many backticks is, or -1.
func closing(line, run string) int {
	for i, left := 0, maxLine; i < len(line) && left > 0; {
		if line[i] != '`' {
			if utf8.RuneStart(line[i]) {
				left--
			}
			i++
			continue
		}
		n := 0
		for i+n < len(line) && line[i+n] == '`' {
			n++
		}
		if n == len(run) {
			return i
		}
		i += n
		left -= n
	}
	return -1
}

func punctuation(c byte) bool {
	return c >= '!' && c <= '/' || c >= ':' && c <= '@' || c >= '[' && c <= '`' || c >= '{' && c <= '~'
}

// Squeeze makes every stretch of white space one space, and takes it off the ends.
func Squeeze(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for s != "" {
		n := strings.IndexFunc(s, isBlank)
		if n < 0 {
			n = len(s)
		}
		if n > 0 {
			if b.Len() > 0 {
				b.WriteByte(' ')
			}
			b.WriteString(s[:n])
		}
		s = strings.TrimLeftFunc(s[n:], isBlank)
	}
	return b.String()
}

func isBlank(r rune) bool {
	switch {
	case r <= ' ', r == 0x7f, r == 0x85, r == 0xa0, r >= 0x2000 && r <= 0x200a:
		return true
	case r < 0x1680:
		return false
	}
	return r == 0x1680 || r == 0x2028 || r == 0x2029 || r == 0x202f || r == 0x205f || r == 0x3000 || r == 0xfeff
}

// first is a string's first n characters.
func first(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for i := range s {
		if n == 0 {
			return s[:i]
		}
		n--
	}
	return s
}

// cut shortens a name to maxName characters with its "…", at a word if there
// is one to end at.
func cut(name string) string {
	runes := []rune(name)
	if len(runes) <= maxName {
		return name
	}
	end := maxName - 1
	for i := end; i >= minCut; i-- {
		if runes[i] == ' ' {
			end = i
			break
		}
	}
	return strings.TrimRight(string(runes[:end]), " ") + "…"
}
