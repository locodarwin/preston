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
	// maxLine is how much of a line is read.
	maxLine = 4000
)

var (
	lineBreak  = regexp.MustCompile(`\r\n|\r|\n`)
	blanks     = regexp.MustCompile(`[\x00-\x20\x7f\x{85}\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]+`)
	rule       = regexp.MustCompile(`^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$`)
	container  = regexp.MustCompile(`^[ \t]*(?:>|(?:[-*+]|[0-9]{1,9}[.)])(?:[ \t]+|$))`)
	fence      = regexp.MustCompile("^[ \t]*(`{3,}[^`]*|~{3,}.*)$")
	fenceEnd   = regexp.MustCompile("^[ \t>]*(`{3,}|~{3,})[ \t]*$")
	checkbox   = regexp.MustCompile(`^[ \t]*\[[ xX]\](?:[ \t]+|$)`)
	callout    = regexp.MustCompile(`^[ \t]*\[![A-Za-z]+\][+-]?`)
	heading    = regexp.MustCompile(`^[ \t]*#{1,6}(?:[ \t]+|$)`)
	headingEnd = regexp.MustCompile(`[ \t]+#+[ \t]*$`)
	tableRule  = regexp.MustCompile(`^[ \t|:-]*$`)
	tag        = regexp.MustCompile(`^</?([A-Za-z][A-Za-z0-9-]*)(?:[ \t/][^<>]*)?>`)
	autolink   = regexp.MustCompile(`^<([A-Za-z][A-Za-z0-9+.-]*:[^ \t<>]*)>`)
	entity     = regexp.MustCompile(`^&(amp|lt|gt|quot|apos|nbsp|#[0-9]{1,7});`)
	entities   = map[string]string{"amp": "&", "lt": "<", "gt": ">", "quot": `"`, "apos": "'", "nbsp": " "}
)

// Of is what a note is called: its title, or without one the first line of
// its text with words in it, 80 characters of it at most. It is empty for a
// note with neither, which is shown as Untitled.
func Of(title, body string) string {
	if name := squeeze(title); name != "" {
		return name
	}
	inFence, inComment := "", false
	for body != "" {
		line := body
		if at := lineBreak.FindStringIndex(body); at != nil {
			line, body = body[:at[0]], body[at[1]:]
		} else {
			body = ""
		}
		line = first(line, maxLine)
		if inFence != "" {
			if m := fenceEnd.FindStringSubmatch(line); m != nil && m[1][0] == inFence[0] && len(m[1]) >= len(inFence) {
				inFence = ""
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
		for {
			if rule.MatchString(line) {
				line = ""
				break
			}
			m := container.FindString(line)
			if m == "" {
				break
			}
			line = line[len(m):]
		}
		if m := fence.FindStringSubmatch(line); m != nil {
			inFence = m[1][:len(m[1])-len(strings.TrimLeft(m[1], m[1][:1]))]
			continue
		}
		line = line[len(checkbox.FindString(line)):]
		line = line[len(callout.FindString(line)):]
		if m := heading.FindString(line); m != "" {
			line = headingEnd.ReplaceAllLiteralString(line[len(m):], "")
		}
		if tableRule.MatchString(line) && strings.Contains(line, "|") {
			continue
		}
		var words string
		words, inComment = plain(line, strings.HasPrefix(strings.TrimLeft(line, " \t"), "|"))
		if name := squeeze(words); name != "" {
			return cut(name)
		}
	}
	return ""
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
				b.WriteString(line[:end])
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
			b.WriteByte(c)
			line = line[1:]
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
	for i := 0; i < len(line); i++ {
		switch line[i] {
		case '\\':
			i++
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

// closing is where a run of just as many backticks is, or -1.
func closing(line, run string) int {
	for i := 0; i < len(line); {
		if line[i] != '`' {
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
	}
	return -1
}

func punctuation(c byte) bool {
	return c >= '!' && c <= '/' || c >= ':' && c <= '@' || c >= '[' && c <= '`' || c >= '{' && c <= '~'
}

// squeeze makes every stretch of white space one space, and takes it off the ends.
func squeeze(s string) string { return strings.Trim(blanks.ReplaceAllLiteralString(s, " "), " ") }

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
