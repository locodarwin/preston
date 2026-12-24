package inbound

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"

	"github.com/locodarwin/preston/server/internal/ydoc"
)

// An email's HTML as blocks of a note, as web/src/lib/import/html.ts reads a saved page.
// Tags are read as what they mean, and all else in them is left behind: nothing in it is
// ever run, fetched or drawn, and no HTML goes into the note.

const (
	// maxNested is how deep lists and quotes go; deeper ones are taken apart.
	maxNested = 12
	// A table past these is its lines.
	maxTableRows, maxTableColumns = 300, 20
	maxHref                       = 2000
	// maxDeep is how many elements in each other are read as what they mean. Of what is
	// deeper only the words and the pictures are taken, since every level costs a pass through all in it.
	maxDeep = 100
)

func set(words string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.Fields(words) {
		out[w] = true
	}
	return out
}

var (
	// hiddenTags are left out with all that is in them.
	hiddenTags = set(`script style template noscript head title svg math canvas object embed applet
		select textarea button datalist map frameset iframe video audio input meta link base`)
	blockTags = set(`address article aside blockquote body caption center dd details dialog dir div dl dt
		fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup html legend li main menu nav
		ol p pre section summary table tbody td tfoot th thead tr ul`)
	markTags = map[string]string{
		"b": "bold", "strong": "bold", "i": "italic", "em": "italic", "cite": "italic", "dfn": "italic", "var": "italic",
		"u": "underline", "ins": "underline", "s": "strike", "del": "strike", "strike": "strike",
		"code": "code", "kbd": "code", "samp": "code", "tt": "code",
	}
	styleMarks = []struct {
		mark string
		says *regexp.Regexp
	}{
		{"bold", regexp.MustCompile(`(?i)(?:^|;)\s*font-weight\s*:\s*(?:bold|[6-9]00)`)},
		{"italic", regexp.MustCompile(`(?i)(?:^|;)\s*font-style\s*:\s*(?:italic|oblique)`)},
		{"strike", regexp.MustCompile(`(?i)(?:^|;)\s*text-decoration(?:-line)?\s*:[^;]*line-through`)},
	}
	// unseen is what a style hides: words put in for a mailbox's preview, or for nobody.
	unseen = regexp.MustCompile(`(?i)(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|(?:font-size|max-height|opacity)\s*:\s*0(?:px|em|pt|%)?\s*(?:;|!|$))`)
	// safeLink is where a link may lead: never javascript:, data:, file: or an address in
	// this Preston.
	safeLink = regexp.MustCompile(`(?i)^(?:https?://|mailto:|tel:)[^\x00-\x20\x7f]+$`)
)

// plainly is text without characters that no text holds, or that show it other than it is.
func plainly(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r == '\t' || r == '\n':
			return r
		case r < 0x20 || r == 0x7f || r == 0xfffe || r == 0xffff,
			r == 0xad, r == 0x34f, r == 0x200b, r == 0xfeff,
			r >= 0x202a && r <= 0x202e, r >= 0x2066 && r <= 0x2069:
			return -1
		case r == 0xa0:
			return ' '
		}
		return r
	}, s)
}

func text(s string) *ydoc.Node { return &ydoc.Node{Type: "text", Text: s} }

func isInline(n *ydoc.Node) bool {
	return n.Type == "text" || n.Type == "image" || n.Type == "hardBreak"
}

func para(c ...*ydoc.Node) *ydoc.Node { return &ydoc.Node{Type: "paragraph", Content: c} }

func link(words, href, title string) *ydoc.Node {
	attrs := map[string]any{"href": href}
	if title != "" {
		attrs["title"] = title
	}
	return &ydoc.Node{Type: "text", Text: words, Marks: []ydoc.Mark{{Type: "link", Attrs: attrs}}}
}

// reader reads one email's HTML.
type reader struct {
	// picture is the address in this Preston of a picture that came with the email, or "".
	picture func(src string) string
	// away counts the pictures that are somewhere on the web, which are not fetched.
	away int
	// spaced says the words so far end in a space, or that none have come in this line.
	spaced bool
	// deep is how many elements the one being read is in.
	deep int
	// taken counts the pieces read so far, and full says there were more than a note holds.
	// Counting while reading keeps the work in proportion, however much was sent.
	taken int
	full  bool
}

// take counts one more piece, and says whether there is room for it.
func (r *reader) take() bool {
	if r.taken++; r.taken > maxNodes {
		r.full = true
	}
	return !r.full
}

// readHTML is the blocks of an email's HTML.
func (r *reader) readHTML(source string) []*ydoc.Node {
	doc, err := html.Parse(strings.NewReader(source))
	if err != nil {
		// More than 512 elements in each other, which is all that the parser refuses.
		return r.wordsOf(source)
	}
	return r.blocks(doc, 0)
}

// skippedTags are the hidden ones whose end is always marked, for reading without a tree.
var skippedTags = set(`script style template noscript title svg math canvas object select textarea button datalist iframe video audio`)

// wordsOf is only the words of HTML, read without a tree, in a line for each block.
func (r *reader) wordsOf(source string) []*ydoc.Node {
	r.spaced = true
	var out []*ydoc.Node
	in := html.NewTokenizer(strings.NewReader(source))
	// The hidden element being passed over, and how many of its kind are open.
	skip, open := "", 0
	for !r.full {
		kind := in.Next()
		if kind == html.ErrorToken {
			break
		}
		token := in.Token()
		switch {
		case skip != "":
			if token.Data == skip && kind == html.StartTagToken {
				open++
			} else if token.Data == skip && kind == html.EndTagToken {
				if open--; open == 0 {
					skip = ""
				}
			}
		case kind == html.StartTagToken && skippedTags[token.Data]:
			skip, open = token.Data, 1
		case kind == html.TextToken:
			out = r.addWords(out, token.Data)
		case kind != html.CommentToken && kind != html.DoctypeToken && (token.Data == "br" || blockTags[token.Data]):
			out = r.addBreak(out)
		}
	}
	return toBlocks(out)
}

// addWords adds text to a run of words.
func (r *reader) addWords(out []*ydoc.Node, source string) []*ydoc.Node {
	if s := r.words(source); s != "" && r.take() {
		out = append(out, text(s))
	}
	return out
}

// addBreak ends the line of a run of words, if there is one. Two ends make a paragraph.
func (r *reader) addBreak(out []*ydoc.Node) []*ydoc.Node {
	r.spaced = true
	n := len(out)
	if n == 0 || n > 1 && out[n-1].Type == "hardBreak" && out[n-2].Type == "hardBreak" || !r.take() {
		return out
	}
	return append(out, &ydoc.Node{Type: "hardBreak"})
}

// deepWords adds the words and pictures of what is too deep to read as what it means.
func (r *reader) deepWords(out []*ydoc.Node, n *html.Node) []*ydoc.Node {
	for c := n.FirstChild; c != nil && !r.full; c = c.NextSibling {
		switch {
		case c.Type == html.TextNode:
			out = r.addWords(out, c.Data)
		case c.Type != html.ElementNode || r.hides(c):
		case c.Data == "img":
			out = append(out, r.image(c)...)
		case c.Data == "br":
			out = r.addBreak(out)
		case blockTags[c.Data]:
			out = r.addBreak(r.deepWords(r.addBreak(out), c))
		default:
			out = r.deepWords(out, c)
		}
	}
	return out
}

// hides says an element and all in it is not to be seen.
func (r *reader) hides(n *html.Node) bool {
	return hiddenTags[n.Data] || has(n, "hidden") || unseen.MatchString(attr(n, "style"))
}

func attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

func has(n *html.Node, key string) bool {
	return slices.ContainsFunc(n.Attr, func(a html.Attribute) bool { return a.Key == key })
}

// blocks is what an element holds, as blocks alone.
func (r *reader) blocks(n *html.Node, deep int) []*ydoc.Node {
	r.spaced = true
	out := toBlocks(r.flow(n, deep))
	r.spaced = true
	return out
}

// flow is what an element holds, words and blocks in one run.
func (r *reader) flow(n *html.Node, deep int) []*ydoc.Node {
	if r.deep == maxDeep {
		return r.deepWords(nil, n)
	}
	r.deep++
	defer func() { r.deep-- }()
	var out []*ydoc.Node
	for c := n.FirstChild; c != nil && !r.full; c = c.NextSibling {
		switch c.Type {
		case html.TextNode:
			out = r.addWords(out, c.Data)
		case html.ElementNode:
			out = append(out, r.element(c, deep)...)
		}
	}
	return out
}

// words is text with the spaces that stand together as one.
func (r *reader) words(s string) string {
	var b strings.Builder
	for _, c := range plainly(s) {
		if c == ' ' || c == '\t' || c == '\n' {
			if !r.spaced {
				b.WriteByte(' ')
			}
			r.spaced = true
			continue
		}
		r.spaced = false
		b.WriteRune(c)
	}
	return b.String()
}

func (r *reader) element(n *html.Node, deep int) []*ydoc.Node {
	style := attr(n, "style")
	if r.hides(n) {
		return nil
	}
	nested := deep < maxNested
	switch n.Data {
	case "br":
		if r.spaced = true; !r.take() {
			return nil
		}
		return []*ydoc.Node{{Type: "hardBreak"}}
	case "hr":
		if r.spaced = true; !r.take() {
			return nil
		}
		return []*ydoc.Node{{Type: "horizontalRule"}}
	case "img":
		return r.image(n)
	case "a":
		inner := r.flow(n, deep)
		if href := strings.TrimSpace(attr(n, "href")); len(href) <= maxHref && safeLink.MatchString(href) {
			mark(inner, ydoc.Mark{Type: "link", Attrs: map[string]any{"href": href}})
		}
		return inner
	case "h1", "h2", "h3", "h4", "h5", "h6":
		level, _ := strconv.Atoi(n.Data[1:])
		out := r.blocks(n, deep)
		if len(out) == 1 && out[0].Type == "paragraph" {
			for _, c := range out[0].Content {
				c.Marks = slices.DeleteFunc(c.Marks, func(m ydoc.Mark) bool { return m.Type == "bold" })
			}
			out[0].Type, out[0].Attrs = "heading", map[string]any{"level": level}
		}
		return out
	case "ul", "ol", "menu", "dir":
		if nested {
			return r.list(n, deep+1)
		}
	case "blockquote":
		inner := r.blocks(n, deep+1)
		if !nested || len(inner) == 0 {
			return inner
		}
		return []*ydoc.Node{{Type: "blockquote", Content: inner}}
	case "pre":
		var b strings.Builder
		rawWords(n, &b)
		r.spaced = true
		code := strings.Trim(plainly(strings.ReplaceAll(b.String(), "\r\n", "\n")), "\n")
		if strings.TrimSpace(code) == "" || !r.take() {
			return nil
		}
		return []*ydoc.Node{{Type: "codeBlock", Content: []*ydoc.Node{text(code)}}}
	case "table":
		return r.table(n, deep)
	}
	if blockTags[n.Data] {
		return r.blocks(n, deep)
	}
	inner := r.flow(n, deep)
	if kind := markTags[n.Data]; kind != "" {
		mark(inner, ydoc.Mark{Type: kind})
	}
	for _, s := range styleMarks {
		if s.says.MatchString(style) {
			mark(inner, ydoc.Mark{Type: s.mark})
		}
	}
	return inner
}

func rawWords(n *html.Node, b *strings.Builder) {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		switch {
		case c.Type == html.TextNode:
			b.WriteString(c.Data)
		case c.Type == html.ElementNode && c.Data == "br":
			b.WriteByte('\n')
		case c.Type == html.ElementNode && !hiddenTags[c.Data]:
			rawWords(c, b)
		}
	}
}

// mark puts a mark on every text in the nodes. Code goes with no other, so it gives way.
func mark(nodes []*ydoc.Node, m ydoc.Mark) {
	for _, n := range nodes {
		if n.Type == "codeBlock" {
			continue
		}
		if n.Type != "text" {
			mark(n.Content, m)
			continue
		}
		isThere := slices.ContainsFunc(n.Marks, func(x ydoc.Mark) bool { return x.Type == m.Type })
		if isThere || m.Type == "code" && len(n.Marks) > 0 {
			continue
		}
		n.Marks = append(slices.DeleteFunc(n.Marks, func(x ydoc.Mark) bool { return x.Type == "code" }), m)
	}
}

func (r *reader) image(n *html.Node) []*ydoc.Node {
	src, alt := strings.TrimSpace(attr(n, "src")), strings.Join(strings.Fields(plainly(attr(n, "alt"))), " ")
	if utf8.RuneCountInString(alt) > 300 {
		alt = string([]rune(alt)[:300])
	}
	if !r.take() {
		return nil
	}
	if at := r.picture(src); at != "" {
		r.spaced = false
		attrs := map[string]any{"src": at}
		if alt != "" {
			attrs["alt"] = alt
		}
		return []*ydoc.Node{{Type: "image", Attrs: attrs}}
	}
	for _, side := range []string{"width", "height"} {
		// One that tells the sender that the email was opened, or holds a layout open.
		if v, err := strconv.Atoi(strings.TrimSuffix(attr(n, side), "px")); err == nil && v <= 3 {
			return nil
		}
	}
	r.away++
	if alt == "" {
		return nil
	}
	r.spaced = false
	return []*ydoc.Node{text(alt)}
}

func (r *reader) list(n *html.Node, deep int) []*ydoc.Node {
	kind := "bulletList"
	var attrs map[string]any
	if n.Data == "ol" {
		kind, attrs = "orderedList", map[string]any{"start": 1}
		if v, err := strconv.Atoi(attr(n, "start")); err == nil && v >= 0 && v < 1e9 {
			attrs["start"] = v
		}
	}
	out := &ydoc.Node{Type: kind, Attrs: attrs}
	add := func(blocks []*ydoc.Node) {
		if len(blocks) == 0 {
			return
		}
		if blocks[0].Type != "paragraph" {
			blocks = append([]*ydoc.Node{para()}, blocks...)
		}
		out.Content = append(out.Content, &ydoc.Node{Type: "listItem", Content: blocks})
	}
	for c := n.FirstChild; c != nil && !r.full; c = c.NextSibling {
		r.spaced = true
		switch {
		case c.Type == html.TextNode:
			if s := strings.TrimSpace(r.words(c.Data)); s != "" && r.take() {
				add([]*ydoc.Node{para(text(s))})
			}
		case c.Type != html.ElementNode:
		case c.Data == "li":
			add(r.blocks(c, deep))
		default:
			inner := toBlocks(r.element(c, deep))
			// A list right in a list, as some programs write one under an item.
			if last := len(out.Content) - 1; last >= 0 {
				out.Content[last].Content = append(out.Content[last].Content, inner...)
			} else {
				add(inner)
			}
		}
	}
	r.spaced = true
	if len(out.Content) == 0 {
		return nil
	}
	return []*ydoc.Node{out}
}

// table is a table with rows and columns of its own. Most in emails only set things in
// their places, and those are what is in them, one after the other.
func (r *reader) table(n *html.Node, deep int) []*ydoc.Node {
	var rows [][]*html.Node
	isData := attr(n, "role") != "presentation"
	var find func(at *html.Node)
	find = func(at *html.Node) {
		for c := at.FirstChild; c != nil; c = c.NextSibling {
			switch c.Data {
			case "thead", "tbody", "tfoot":
				find(c)
			case "caption":
				isData = false
			case "tr":
				var cells []*html.Node
				for td := c.FirstChild; td != nil; td = td.NextSibling {
					if td.Type != html.ElementNode || td.Data != "td" && td.Data != "th" {
						continue
					}
					for _, span := range []string{"colspan", "rowspan"} {
						if v := attr(td, span); v != "" && v != "1" {
							isData = false
						}
					}
					cells = append(cells, td)
				}
				if len(cells) > 0 {
					rows = append(rows, cells)
				}
			}
		}
	}
	find(n)
	isData = isData && deep < maxNested && len(rows) > 1 && len(rows) <= maxTableRows &&
		len(rows[0]) > 1 && len(rows[0]) <= maxTableColumns && !holdsTable(n) &&
		!slices.ContainsFunc(rows, func(row []*html.Node) bool { return len(row) != len(rows[0]) })
	if !isData {
		return r.blocks(n, deep)
	}
	out := &ydoc.Node{Type: "table"}
	said := false
	for _, row := range rows {
		if r.full {
			break
		}
		tr := &ydoc.Node{Type: "tableRow"}
		for _, td := range row {
			cell := &ydoc.Node{Type: "tableCell", Content: r.blocks(td, maxNested)}
			if td.Data == "th" {
				cell.Type = "tableHeader"
			}
			if len(cell.Content) == 0 {
				cell.Content = []*ydoc.Node{para()}
			} else {
				said = true
			}
			tr.Content = append(tr.Content, cell)
		}
		out.Content = append(out.Content, tr)
	}
	if !said {
		return nil
	}
	return []*ydoc.Node{out}
}

// holdsTable says whether there is a table in a table. It looks once: the first one found
// ends it, and one that holds none is not looked into again.
func holdsTable(n *html.Node) bool {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Data == "table" || holdsTable(c) {
			return true
		}
	}
	return false
}

// toBlocks is words and blocks in one run as blocks alone: the words between them in
// paragraphs, and a new one where a line was left empty.
func toBlocks(flow []*ydoc.Node) []*ydoc.Node {
	var out, line []*ydoc.Node
	flush := func() {
		if line = trimmed(line); len(line) > 0 {
			out = append(out, para(line...))
		}
		line = nil
	}
	for _, n := range flow {
		if !isInline(n) {
			flush()
			out = append(out, n)
			continue
		}
		if n.Type == "hardBreak" && len(line) > 0 && line[len(line)-1].Type == "hardBreak" {
			flush()
			continue
		}
		line = append(line, n)
	}
	flush()
	return out
}

// trimmed is a line with no spaces or breaks at its ends.
func trimmed(line []*ydoc.Node) []*ydoc.Node {
	isEmpty := func(n *ydoc.Node) bool { return n.Type == "hardBreak" || n.Type == "text" && n.Text == "" }
	for len(line) > 0 {
		if first := line[0]; first.Type == "text" {
			first.Text = strings.TrimLeft(first.Text, " \t\n")
		}
		if !isEmpty(line[0]) {
			break
		}
		line = line[1:]
	}
	for len(line) > 0 {
		last := line[len(line)-1]
		if last.Type == "text" {
			last.Text = strings.TrimRight(last.Text, " \t\n")
		}
		if !isEmpty(last) {
			break
		}
		line = line[:len(line)-1]
	}
	return line
}

var blankLines = regexp.MustCompile(`\n[ \t]*(\n[ \t]*)+`)

// readPlain is the blocks of plain text: paragraphs at blank lines, with the line breaks in
// each kept.
func (r *reader) readPlain(source string) []*ydoc.Node {
	source = plainly(strings.ReplaceAll(strings.ReplaceAll(source, "\r\n", "\n"), "\r", "\n"))
	var out []*ydoc.Node
	for _, part := range blankLines.Split(source, -1) {
		var line []*ydoc.Node
		for _, s := range strings.Split(part, "\n") {
			if s = strings.TrimSpace(s); s == "" {
				continue
			}
			if !r.take() {
				break
			}
			if len(line) > 0 {
				line = append(line, &ydoc.Node{Type: "hardBreak"})
			}
			line = append(line, linked(s)...)
		}
		if len(line) > 0 {
			out = append(out, para(line...))
		}
		if r.full {
			break
		}
	}
	return out
}

var webAddress = regexp.MustCompile(`https?://[^\s<>"]*[^\s<>"'.,;:!?)\]]`)

// linked is a line of plain text with the web addresses in it as links.
func linked(s string) []*ydoc.Node {
	var out []*ydoc.Node
	at := 0
	for _, m := range webAddress.FindAllStringIndex(s, -1) {
		href := s[m[0]:m[1]]
		if len(href) > maxHref {
			continue
		}
		if m[0] > at {
			out = append(out, text(s[at:m[0]]))
		}
		out = append(out, link(href, href, ""))
		at = m[1]
	}
	if at < len(s) {
		out = append(out, text(s[at:]))
	}
	return out
}

// The most of one email that goes in a note, in nodes and in characters.
const (
	maxNodes = 20_000
	maxChars = 300_000
)

// room is what is left of them.
type room struct{ nodes, chars int }

// cut is the blocks as far as there is room for them, and whether that was all.
func (m *room) cut(nodes []*ydoc.Node) ([]*ydoc.Node, bool) {
	for i, n := range nodes {
		if m.nodes--; m.nodes < 0 || m.chars <= 0 {
			return nodes[:i], false
		}
		if n.Type == "text" {
			for _, k := range n.Marks {
				if href, ok := k.Attrs["href"].(string); ok {
					m.chars -= len(href)
				}
			}
			if c := utf8.RuneCountInString(n.Text); c > m.chars {
				n.Text, m.chars = string([]rune(n.Text)[:max(0, m.chars)]), 0
				return nodes[:i+1], false
			} else {
				m.chars -= c
			}
			continue
		}
		if len(n.Content) == 0 {
			continue
		}
		kept, all := m.cut(n.Content)
		if all {
			continue
		}
		// What is left of a list or a table must still be one.
		if n.Content = kept; len(kept) == 0 || n.Type == "tableRow" {
			return nodes[:i], false
		}
		return nodes[:i+1], false
	}
	return nodes, true
}
