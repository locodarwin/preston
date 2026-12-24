package asking

import (
	"crypto/sha256"
	"encoding/base64"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/locodarwin/preston/server/internal/notename"
	"github.com/locodarwin/preston/server/internal/syncer"
)

const (
	// passageLen is about how long a passage is, in characters: enough to say something,
	// and little enough to say one thing. A paragraph up to half as long again stays whole.
	passageLen = 900
	// shortest is what a passage has at least before a heading begins another.
	shortest = 300
	// mostPassages is how many are read of one note.
	mostPassages = 400
)

// paragraph is one of a note, or a piece of a long one.
type paragraph struct {
	Text string
	// Link is the paragraph's number for a link to it (web/src/lib/docs/paragraphLink.ts):
	// of its words alone, by which the app finds it. Empty for a field.
	Link string
}

// passage is a piece of a note, as it is read.
type passage struct {
	Place int
	// Name is the note's, and Under the heading that its first words stand under.
	Name, Under string
	Paragraphs  []paragraph
}

// Words are what it says, without its name.
func (p passage) Words() string {
	var b strings.Builder
	if p.Under != "" {
		b.WriteString(p.Under + "\n")
	}
	for i, x := range p.Paragraphs {
		if i > 0 {
			b.WriteByte('\n')
		}
		b.WriteString(x.Text)
	}
	return b.String()
}

// Text is all of it.
func (p passage) Text() string { return strings.TrimSpace(p.Name + "\n" + p.Words()) }

// Hash names it by its words, so that one that has not changed is not read again.
func (p passage) Hash() string {
	sum := sha256.Sum256([]byte(p.Text()))
	return base64.RawURLEncoding.EncodeToString(sum[:16])
}

// numberOf is a number for some words, as the app makes it (web/src/lib/docs/headingFolds.ts).
func numberOf(words string) string {
	h := uint32(0x811c9dc5)
	for _, unit := range utf16.Encode([]rune(words)) {
		h = (h ^ uint32(unit)) * 0x01000193
	}
	return strconv.FormatUint(uint64(h), 36)
}

func linkTo(words string) string { return "0.0." + numberOf(words) }

var (
	headingLine = regexp.MustCompile(`^ {0,3}#{1,6}[ \t]`)
	fenceLine   = regexp.MustCompile("^ {0,3}(```+|~~~+)")
)

// sections are a text cut before each heading. headed says that one starts with its heading.
func sections(body string, see func(text string, headed bool)) {
	fence, headed, from := "", false, 0
	for at := 0; at < len(body); {
		end := len(body)
		if i := strings.IndexByte(body[at:], '\n'); i >= 0 {
			end = at + i + 1
		}
		line := body[at:end]
		if m := fenceLine.FindStringSubmatch(line); m != nil {
			if fence == "" {
				fence = m[1]
			} else if m[1][0] == fence[0] && len(m[1]) >= len(fence) {
				fence = ""
			}
		} else if fence == "" && headingLine.MatchString(line) {
			if at > from {
				see(body[from:at], headed)
			}
			from, headed = at, true
		}
		at = end
	}
	if from < len(body) {
		see(body[from:], headed)
	}
}

// cut makes passages of a note, at its headings and between its paragraphs. The fields come
// last. A note with nothing but a name is one passage.
func cut(n syncer.AskedNote) []passage {
	var out []passage
	now, long, under := passage{Name: n.Name}, 0, ""
	flush := func() {
		if len(now.Paragraphs) > 0 && len(out) < mostPassages {
			now.Place = len(out)
			out = append(out, now)
		}
		now, long = passage{Name: n.Name, Under: under}, 0
	}
	add := func(p paragraph) {
		size := utf8.RuneCountInString(p.Text)
		if long > 0 && long+size > passageLen {
			flush()
		}
		now.Paragraphs, long = append(now.Paragraphs, p), long+size
	}
	sections(n.Body, func(text string, headed bool) {
		if len(out) >= mostPassages {
			return
		}
		first := headed
		notename.Lines(text, 0, true, true, func(line string) bool {
			line = notename.Squeeze(line)
			if line == "" {
				return true
			}
			link := linkTo(line)
			if first {
				first, under = false, ""
				if long >= shortest {
					flush()
				}
				add(paragraph{Text: line, Link: link})
				// What follows in passages of its own stands under this heading.
				under = line
				return true
			}
			for _, piece := range pieces(line) {
				add(paragraph{Text: piece, Link: link})
			}
			return len(out) < mostPassages
		})
	})
	flush()
	under = ""
	now = passage{Name: n.Name}
	for _, f := range n.Fields {
		if f.Kind == "link" || f.Kind == "picture" {
			continue // only an ID
		}
		if v := notename.Squeeze(f.Value); v != "" {
			for _, piece := range pieces(notename.Squeeze(f.Name) + ": " + v) {
				add(paragraph{Text: piece})
			}
		}
	}
	flush()
	if len(out) == 0 && n.Name != "" {
		out = append(out, passage{Name: n.Name})
	}
	return out
}

// pieces cuts a paragraph that is too long for one passage, after a sentence where it can.
func pieces(text string) []string {
	const most = passageLen * 3 / 2
	var out []string
	for utf8.RuneCountInString(text) > most {
		// The first most characters, and the last end of a sentence, or of a word, in them.
		end, n := len(text), 0
		for i := range text {
			if n == passageLen {
				end = i
				break
			}
			n++
		}
		at := end
		if i := strings.LastIndexAny(text[:end], ".!?。！？"); i > end/2 {
			_, size := utf8.DecodeRuneInString(text[i:])
			at = i + size
		} else if i := strings.LastIndexByte(text[:end], ' '); i > end/2 {
			at = i
		}
		out = append(out, strings.TrimSpace(text[:at]))
		text = strings.TrimSpace(text[at:])
	}
	if text != "" {
		out = append(out, text)
	}
	return out
}

// Some models for embeddings want to be told what a text is. These are the common ones that
// do, by a part of their name.
var prefixes = []struct{ model, note, question string }{
	{"nomic-embed", "search_document: ", "search_query: "},
	{"e5-", "passage: ", "query: "},
}

func toEmbed(model, text string, question bool) string {
	for _, p := range prefixes {
		if strings.Contains(strings.ToLower(model), p.model) {
			if question {
				return p.question + text
			}
			return p.note + text
		}
	}
	return text
}

// pack makes a vector small enough to keep: a byte for each number, the largest being 127.
// Its length is lost, which cosine does not ask for.
func pack(v []float32) []byte {
	var most float64
	for _, x := range v {
		most = max(most, math.Abs(float64(x)))
	}
	out := make([]byte, len(v))
	if most == 0 {
		return out
	}
	for i, x := range v {
		out[i] = byte(int8(math.Round(float64(x) / most * 127)))
	}
	return out
}

// near is how close in meaning a packed vector is to what is looked for, up to 1.
func near(want []float32, packed []byte) float64 {
	if len(want) != len(packed) {
		return 0 // of another model
	}
	var dot float32
	var size int64
	for i, x := range want {
		y := int8(packed[i])
		dot += x * float32(y)
		size += int64(y) * int64(y)
	}
	if size == 0 {
		return 0
	}
	return float64(dot) / math.Sqrt(float64(size))
}

// unit is a vector made 1 long, as near wants it.
func unit(v []float32) []float32 {
	var sum float64
	for _, x := range v {
		sum += float64(x) * float64(x)
	}
	size := float32(math.Sqrt(sum))
	if size == 0 {
		return v
	}
	out := slices.Clone(v)
	for i := range out {
		out[i] /= size
	}
	return out
}
