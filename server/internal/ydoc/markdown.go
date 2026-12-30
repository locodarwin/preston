package ydoc

import (
	"bytes"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// Writing Markdown. The rule is that the editor reads back what is
// written as the same document (TestRenderReadsBack, docVectors.spec.ts),
// not that the text matches what the editor itself writes: the editor's
// Markdown leaves some text that reads back differently ("# not a heading"
// comes back as a heading), which the server's escapes.

// languagePattern is a code block's language as the editor keeps it
// (safeLanguage in web/src/lib/docs/diagrams.ts): a plain name, the first
// word of the fence's info string; anything else is no language.
var languagePattern = regexp.MustCompile(`^[A-Za-z0-9_+#.-]{1,30}$`)

// Markdown writes a document as Markdown.
func Markdown(doc *Node) string {
	if doc == nil {
		return ""
	}
	content := shallow(Normalize(doc).Content, 1, true)
	// The editor keeps an empty paragraph after a last block that is not
	// one (a list, a table), for the cursor to go to; it is not written,
	// as the editor's own Markdown leaves it out.
	for len(content) > 0 && content[len(content)-1].Type == "paragraph" && len(content[len(content)-1].Content) == 0 {
		content = content[:len(content)-1]
	}
	// A NUL typed into the document never reaches the text: Postgres refuses
	// it, and nothing shows one.
	return strings.ReplaceAll(strings.Join(texts(written(content)), "\n\n"), "\x00", "")
}

// maxDepth is how deep a document is written as Markdown. Each level
// writes everything inside it again (a quote's "> " before each line), so
// a document nested further, which its Yjs can be, would take time of
// its depth squared.
const maxDepth = 200

// holdsBlocks are the nodes any block may go in.
var holdsBlocks = map[string]bool{"doc": true, "blockquote": true, "callout": true, "listItem": true, "taskItem": true, "column": true, "fold": true, "tableCell": true, "tableHeader": true}

// textblocks hold only inline content, so they nest no further.
var textblocks = map[string]bool{"paragraph": true, "heading": true, "codeBlock": true, "foldTitle": true}

// shallow is nodes at a depth with anything below maxDepth turned into a
// paragraph of its text, where a block may go (in holds); lists and
// tables, whose children cannot be paragraphs, go on to their first nodes
// that hold blocks, two levels down at most. It gives back nodes itself
// when nothing is that deep.
func shallow(nodes []*Node, depth int, holds bool) []*Node {
	var out []*Node
	for i, n := range nodes {
		next := n
		switch {
		case len(n.Content) == 0 || textblocks[n.Type]:
		case depth >= maxDepth && holds:
			next = &Node{Type: "paragraph", Content: inlineOf(n, nil)}
		default:
			if kids := shallow(n.Content, depth+1, holdsBlocks[n.Type]); &kids[0] != &n.Content[0] {
				c := *n
				c.Content = kids
				next = &c
			}
		}
		if next != n && out == nil {
			out = append(make([]*Node, 0, len(nodes)), nodes[:i]...)
		}
		if out != nil {
			out = append(out, next)
		}
	}
	if out == nil {
		return nodes
	}
	return out
}

// inlineOf is the inline content of every textblock in n, a line apart.
func inlineOf(n *Node, out []*Node) []*Node {
	if textblocks[n.Type] {
		if len(out) > 0 {
			out = append(out, &Node{Type: "hardBreak"})
		}
		return append(out, n.Content...)
	}
	for _, c := range n.Content {
		out = inlineOf(c, out)
	}
	return out
}

// blocks writes the blocks in another one.
func blocks(nodes []*Node) []string {
	return texts(within(nodes, true))
}

func texts(pieces []piece) []string {
	out := make([]string, 0, len(pieces))
	for _, p := range pieces {
		out = append(out, p.md)
	}
	return out
}

// endsBare is a list whose last item is only its marker.
var endsBare = regexp.MustCompile(`(?:^|\n) *(?:[-*+]|\d+\.)$`)

// within writes the blocks in another one. In a list, some take what comes
// after an empty last item out of it, so that item says it is empty.
// The last block says so where a marker may come after it.
func within(nodes []*Node, last bool) []piece {
	out := written(nodes)
	for i := range out {
		if (last || i < len(out)-1) && isList(out[i].node.Type) && endsBare.MatchString(out[i].md) {
			out[i].md += " &nbsp;"
		}
	}
	return out
}

// piece is a block and the Markdown it is written as.
type piece struct {
	node *Node
	md   string
}

// written writes the blocks that stand after one another. A block that writes
// nothing (a note style with nothing set, a view with no ID) takes no place,
// or it would read as empty paragraphs.
func written(nodes []*Node) []piece {
	out := make([]piece, 0, len(nodes))
	alt := false
	for i, n := range nodes {
		// Two lists of a kind in a row would read as one: the second
		// takes the other marker.
		if i > 0 && readsOn(nodes[i-1], n) {
			alt = !alt
		} else {
			alt = false
		}
		s := ""
		if alt {
			s = list(n, true)
		} else {
			s = block(n)
		}
		if s != "" {
			out = append(out, piece{n, s})
		}
	}
	return out
}

// readsOn reports whether a list right after another would be more of it, as a
// checklist after bullets is too.
func readsOn(a, b *Node) bool {
	return isList(a.Type) && isList(b.Type) && (a.Type == "orderedList") == (b.Type == "orderedList")
}

// isLines reports whether a block is lines of words.
func isLines(n *Node) bool {
	return n.Type == "paragraph" || n.Type == "heading"
}

func isList(t string) bool {
	return t == "bulletList" || t == "orderedList" || t == "taskList"
}

func block(n *Node) string {
	if s, ok := formatted(n); ok {
		return s
	}
	switch n.Type {
	case "paragraph":
		if len(withoutEndBreaks(n.Content)) == 0 {
			// Markdown has no empty paragraph; the editor reads this as one.
			return "&nbsp;"
		}
		return inline(n.Content, inParagraph) + caption(n.Content)
	case "heading":
		level := 1
		if l, ok := n.Attr("level").(int64); ok && l >= 1 && l <= 6 {
			level = int(l)
		}
		return strings.Repeat("#", level) + " " + closingHashes.ReplaceAllString(inline(n.Content, inHeading), `$1\$2`)
	case "codeBlock":
		body := plain(n.Content)
		fence := "```"
		for strings.Contains(body, fence) {
			fence += "`"
		}
		lang, _ := n.Attr("language").(string)
		return fence + lang + "\n" + body + "\n" + fence
	case "horizontalRule":
		return "---"
	case "blockquote":
		return quote(strings.Join(blocks(n.Content), "\n\n"))
	case "callout":
		kind, _ := n.Attr("kind").(string)
		if !calloutKinds[kind] {
			kind = "note"
		}
		head := "> [!" + strings.ToUpper(kind) + "]"
		if len(n.Content) == 1 && n.Content[0].Type == "paragraph" && len(n.Content[0].Content) == 0 {
			return head
		}
		md := quote(strings.Join(blocks(n.Content), "\n\n"))
		if len(n.Content) > 0 && underWords(n.Content[0]) {
			return head + "\n>\n" + md
		}
		return head + "\n" + md
	case "bulletList", "orderedList", "taskList":
		return list(n, false)
	case "table":
		return table(n)
	}
	// A node this server does not know keeps its text.
	return inline(n.Content, inParagraph)
}

// underWords reports whether a block right under a line of words would be read
// as more of them, or would make them something else: a divider makes a heading
// of them, and only a list that begins with 1 can begin there.
func underWords(n *Node) bool {
	switch n.Type {
	case "horizontalRule", "table":
		return true
	case "orderedList":
		return startOf(n) != 1 || beginsEmpty(n)
	}
	return beginsEmpty(n)
}

func startOf(list *Node) int64 {
	if s, ok := list.Attr("start").(int64); ok {
		return s
	}
	return 1
}

// quote puts Markdown in a block quote.
func quote(md string) string {
	lines := strings.Split(md, "\n")
	for i, l := range lines {
		if l == "" {
			lines[i] = ">"
		} else {
			lines[i] = "> " + l
		}
	}
	return strings.Join(lines, "\n")
}

// calloutKinds are GitHub's boxes, written `> [!NOTE]` and so on.
var calloutKinds = map[string]bool{"note": true, "tip": true, "important": true, "warning": true, "caution": true}

func list(n *Node, alt bool) string {
	start := startOf(n)
	items := make([]string, 0, len(n.Content))
	for i, item := range n.Content {
		marker := "- "
		if alt {
			marker = "* "
		}
		box := ""
		if n.Type == "taskList" {
			box = "[ ] "
			if checked, _ := item.Attr("checked").(bool); checked {
				box = "[x] "
			}
		}
		if n.Type == "orderedList" {
			delim := ". "
			if alt {
				delim = ") "
			}
			marker = strconv.FormatInt(start+int64(i), 10) + delim
		}
		indent := strings.Repeat(" ", len(marker))
		var b strings.Builder
		content, first := item.Content, ""
		if n.Type != "taskList" && len(content) > 1 && content[0].Type == "paragraph" && len(content[0].Content) == 0 {
			// An empty line and then a blank one would end the item. A quote, a
			// box, code or a table can stand by the marker, and is read as under
			// an empty line; before anything else the line is written out.
			switch next := content[1]; {
			case next.Type == "blockquote", next.Type == "callout", next.Type == "codeBlock", next.Type == "table" && !needsMarkers(next):
				content = content[1:]
			case isList(next.Type):
			default:
				first = "&nbsp;"
			}
		}
		under := within(content, false)
		for j, p := range under {
			s := p.md
			if j == 0 && p.node.Type == "paragraph" && len(p.node.Content) == 0 {
				s = first
			}
			if j > 0 {
				// A nested list follows its text directly; anything else
				// after a blank line, which also ends a drawing, a fold and the like.
				if isList(p.node.Type) && (startOf(p.node) == 1 || b.Len() == 0 && box == "") && isLines(under[j-1].node) {
					b.WriteString("\n")
				} else {
					b.WriteString("\n\n")
				}
				if beginsEmpty(p.node) {
					// Right under words, a marker with nothing after it is one more
					// word of theirs, or a dash that makes them a heading.
					mark, rest, _ := strings.Cut(s, "\n")
					s = strings.TrimSuffix(mark, " &nbsp;") + " &nbsp;"
					if rest != "" {
						s += "\n" + rest
					}
				}
			}
			b.WriteString(s)
		}
		if b.Len() == 0 && i == len(n.Content)-1 && (box != "" || !slices.ContainsFunc(n.Content, holdsWords)) {
			// With nothing after it, some take the marker or the box for words.
			b.WriteString("&nbsp;")
		}
		lines := strings.Split(b.String(), "\n")
		for k := range lines {
			switch {
			case k == 0 && box != "" && lines[k] == "":
				// An empty item keeps its box, with the space after it.
				lines[k] = marker + box
			case k == 0:
				lines[k] = strings.TrimRight(marker+box+lines[k], " ")
			case lines[k] != "":
				lines[k] = indent + lines[k]
			}
		}
		items = append(items, strings.Join(lines, "\n"))
	}
	return strings.Join(items, "\n")
}

// table writes a table. One whose cells each hold lines of text is written as
// Markdown has it: its first row is the header, and each column takes the
// alignment its first cell has. Any other is written with markers (richTable).
func table(n *Node) string {
	if needsMarkers(n) {
		return richTable(n)
	}
	cols, cells := 0, 0
	for _, r := range n.Content {
		cols = max(cols, len(r.Content))
		cells += len(r.Content)
	}
	if cols == 0 {
		return ""
	}
	if whole := cols * len(n.Content); whole > 1000 && whole > 4*cells {
		// Filled up to its widest row, it would be far more than it is.
		return richTable(n)
	}
	line := func(cells []string) string {
		return "| " + strings.Join(cells, " | ") + " |"
	}
	var out []string
	for i, r := range n.Content {
		cells := make([]string, cols)
		for j, c := range r.Content {
			cells[j], _ = cellLine(c)
		}
		out = append(out, line(cells))
		if i == 0 {
			rule := make([]string, cols)
			for j := range rule {
				rule[j] = "---"
				if j < len(r.Content) {
					switch r.Content[j].Attr("align") {
					case "left":
						rule[j] = ":--"
					case "center":
						rule[j] = ":-:"
					case "right":
						rule[j] = "--:"
					}
				}
			}
			out = append(out, line(rule))
		}
	}
	return strings.Join(out, "\n")
}

// cellLine writes what a cell holds on one line, where that can be read back:
// paragraphs of text, with <br> for a line break and two for the next paragraph.
func cellLine(c *Node) (string, bool) {
	parts := make([]string, 0, len(c.Content))
	for i, p := range c.Content {
		if p.Type != "paragraph" || caption(p.Content) != "" {
			return "", false
		}
		content := withoutEndBreaks(p.Content)
		if len(content) == 0 {
			if len(c.Content) > 1 {
				parts = append(parts, "&nbsp;")
			}
			continue
		}
		for j, n := range content {
			broken := n.Type == "hardBreak" || n.IsText() && strings.HasPrefix(n.Text, "\n")
			if broken && (j == 0 && i > 0 || j > 0 && (content[j-1].Type == "hardBreak" || strings.HasSuffix(content[j-1].Text, "\n"))) ||
				strings.Contains(n.Text, "\n\n") || hasCode(n.Marks) && strings.Contains(n.Text, `\|`) {
				return "", false
			}
		}
		if last := content[len(content)-1]; strings.HasSuffix(last.Text, "\n") {
			return "", false
		}
		parts = append(parts, inline(content, inCell))
	}
	return strings.ReplaceAll(strings.Join(parts, "<br><br>"), "|", `\|`), true
}

// plain is the text of a code block.
func plain(nodes []*Node) string {
	var b strings.Builder
	for _, n := range nodes {
		b.WriteString(n.Text)
	}
	return b.String()
}

// markOrder is the order marks open in, outermost first: code is always
// innermost, since nothing nests inside it.
var markOrder = map[string]int{"link": 0, "bold": 1, "italic": 2, "strike": 3, "underline": 4, "highlight": 5, "textStyle": 6, "code": 7}

func openMark(m Mark) string {
	switch m.Type {
	case "bold":
		return "**"
	case "italic":
		return "*"
	case "strike":
		return "~~"
	case "underline":
		return "<u>"
	case "link":
		return "["
	case "highlight", "textStyle":
		return htmlMarkOpen(m)
	}
	return ""
}

func closeMark(m Mark) string {
	switch m.Type {
	case "bold":
		return "**"
	case "italic":
		return "*"
	case "strike":
		return "~~"
	case "underline":
		return "</u>"
	case "link":
		href, _ := m.Attrs["href"].(string)
		// A backslash is one only before a letter.
		dest := hrefEscape.ReplaceAllString(href, `\\$1`)
		if dest == "" || strings.ContainsAny(dest, " ()<>") {
			dest = "<" + strings.NewReplacer("<", "%3C", ">", "%3E").Replace(dest) + ">"
		}
		if title, ok := m.Attrs["title"].(string); ok && title != "" {
			return "](" + dest + ` "` + linkTitle.Replace(title) + `")`
		}
		return "](" + dest + ")"
	case "highlight", "textStyle":
		return htmlMarkClose(m)
	}
	return ""
}

// withoutEndBreaks leaves out the hard breaks a block ends with: Markdown
// has no break at the end of a block, and reads the backslash of one as a
// backslash.
func withoutEndBreaks(nodes []*Node) []*Node {
	for len(nodes) > 0 && nodes[len(nodes)-1].Type == "hardBreak" {
		nodes = nodes[:len(nodes)-1]
	}
	return nodes
}

// lineKind is where inline text goes, and so what its line breaks become.
type lineKind int

const (
	inParagraph lineKind = iota
	inHeading            // one line: a space
	inCell               // one line of a table: <br>
)

// span is a stretch of inline Markdown: text, the asterisks and the like that
// open or close a mark, or anything else.
type span struct {
	md   string
	kind spanKind
}

type spanKind int

const (
	rawSpan spanKind = iota
	textSpan
	openSpan
	closeSpan
)

// inline writes text with its marks. A hard break at the end is left out.
func inline(nodes []*Node, kind lineKind) string {
	nodes = marksOffSpaces(withoutEndBreaks(nodes))
	var out []span
	add := func(k spanKind, md string) {
		if md != "" {
			out = append(out, span{md, k})
		}
	}
	type opened struct {
		mark  Mark
		delim string
	}
	var open []opened
	closeTo := func(keep int) {
		for len(open) > keep {
			o := open[len(open)-1]
			switch {
			case o.delim != "":
				add(closeSpan, o.delim)
			case o.mark.Type == "strike":
				add(closeSpan, "~~")
			default:
				add(rawSpan, closeMark(o.mark))
			}
			open = open[:len(open)-1]
		}
	}
	// prefix is how many of the open marks the marks given continue.
	prefix := func(marks []Mark) int {
		k := 0
		for k < len(open) && k < len(marks) && sameMarks([]Mark{open[k].mark}, marks[k:k+1]) {
			k++
		}
		return k
	}
	textMarks := func(n *Node) []Mark {
		var out []Mark
		for _, m := range n.Marks {
			if m.Type != "code" {
				out = append(out, m)
			}
		}
		sortMarks(out)
		return out
	}
	at := firstLine
	for i, n := range nodes {
		if n.Type == "hardBreak" {
			closeTo(0)
			switch kind {
			case inHeading:
				add(rawSpan, " ")
			case inCell:
				add(rawSpan, "<br>")
			default:
				add(rawSpan, "\\\n")
				at = nextLine
			}
			continue
		}
		if n.Type == "image" {
			// An image carries no marks: those around it close first.
			closeTo(0)
			alone := kind == inParagraph && len(nodes) == 1
			add(rawSpan, image(n)+imageExtras(n, alone))
			at = midLine
			continue
		}
		if !n.IsText() {
			continue
		}
		marks := textMarks(n)
		code := hasCode(n.Marks)
		keep := prefix(marks)
		closeTo(keep)
		body := n.Text
		switch kind {
		case inHeading:
			body = strings.ReplaceAll(body, "\n", " ")
		case inCell:
			if i == 0 && strings.HasPrefix(body, "\n") {
				at = midLine
			}
		}
		// Spaces at the edges of marked text go outside the marks that
		// open or close there, where Markdown expects them.
		if len(marks) > keep && !code && delimited(marks[keep:]) {
			trimmed := strings.TrimLeft(body, " \t")
			add(textSpan, escape(body[:len(body)-len(trimmed)], at))
			if len(trimmed) < len(body) {
				at = midLine
			}
			body = trimmed
		}
		for _, m := range marks[keep:] {
			delim := ""
			switch m.Type {
			case "bold", "italic":
				// After an asterisk, another would run into it: underscores
				// say the same and stay apart.
				c := "*"
				if len(out) > 0 && strings.HasSuffix(out[len(out)-1].md, "*") {
					c = "_"
				}
				delim = c
				if m.Type == "bold" {
					delim = c + c
				}
				add(openSpan, delim)
			case "strike":
				add(openSpan, "~~")
			default:
				add(rawSpan, openMark(m))
			}
			open = append(open, opened{m, delim})
		}
		next := 0
		if i+1 < len(nodes) && nodes[i+1].IsText() {
			next = prefix(textMarks(nodes[i+1]))
		}
		trail := ""
		closing := make([]Mark, 0, len(open))
		for _, o := range open[min(next, len(open)):] {
			closing = append(closing, o.mark)
		}
		if next < len(open) && !code && delimited(closing) {
			trimmed := strings.TrimRight(body, " \t")
			trail = body[len(trimmed):]
			body = trimmed
		}
		switch {
		case code:
			if kind == inCell {
				body = strings.ReplaceAll(body, "\n", " ")
			}
			add(rawSpan, codeSpan(body))
		case kind == inCell:
			for k, line := range strings.Split(body, "\n") {
				if k > 0 {
					add(rawSpan, "<br>")
				}
				add(textSpan, escape(line, at))
				at = midLine
			}
		default:
			add(textSpan, escape(body, at))
		}
		at = midLine
		if trail != "" {
			closeTo(next)
			add(textSpan, trail)
		}
	}
	closeTo(0)
	return joinSpans(out)
}

// marksOffSpaces takes bold and the like off text that is only spaces, unless
// they stay open from before it to after it: Markdown has none around nothing.
func marksOffSpaces(nodes []*Node) []*Node {
	blank := func(n *Node) bool {
		return n.IsText() && !hasCode(n.Marks) && strings.Trim(n.Text, " \t") == ""
	}
	inOrder := func(i int) []Mark {
		if i < 0 || i >= len(nodes) {
			return nil
		}
		ms := slices.Clone(nodes[i].Marks)
		sortMarks(ms)
		return ms
	}
	out := nodes
	for i := 0; i < len(nodes); i++ {
		if !blank(nodes[i]) || !delimited(nodes[i].Marks) {
			continue
		}
		var keep []Mark
		open := true
		prev, next := inOrder(i-1), inOrder(i+1)
		for k, m := range inOrder(i) {
			// One closes with those outside of it.
			open = open && k < len(prev) && k < len(next) &&
				sameMarks(prev[k:k+1], []Mark{m}) && sameMarks(next[k:k+1], []Mark{m})
			if open || !delimited([]Mark{m}) {
				keep = append(keep, m)
			}
		}
		if len(keep) == len(nodes[i].Marks) {
			continue
		}
		if &out[0] == &nodes[0] {
			out = slices.Clone(nodes)
			nodes = out
		}
		out[i] = &Node{Type: "text", Text: out[i].Text, Marks: keep}
		// The one before may have kept a mark for the sake of this one.
		i = max(i-2, -1)
	}
	return Normalize(&Node{Type: "paragraph", Content: out}).Content
}

// joinSpans puts inline Markdown together. Asterisks open or close a mark only
// where a word meets them, or no word is on the other side: after "**so.**" a
// letter would leave them as asterisks. The character in the way is written as
// a reference, which is no letter to whoever looks for one.
func joinSpans(spans []span) string {
	after := func(i int) rune {
		for i++; i < len(spans); i++ {
			if r, _ := utf8.DecodeRuneInString(spans[i].md); spans[i].md != "" {
				return r
			}
		}
		return 0
	}
	before := func(i int) rune {
		for i--; i >= 0; i-- {
			if r, _ := utf8.DecodeLastRuneInString(spans[i].md); spans[i].md != "" {
				return r
			}
		}
		return 0
	}
	// tildeApart keeps a tilde before the two of a strikethrough apart from them.
	tildeApart := func(i int) {
		if i > 0 && spans[i].md == "~~" && spans[i-1].kind == textSpan && strings.HasSuffix(spans[i-1].md, `\~`) {
			spans[i-1].md = strings.TrimSuffix(spans[i-1].md, `\~`) + "&#126;"
		}
	}
	reference := func(i, step int) {
		for i += step; i >= 0 && i < len(spans); i += step {
			s := spans[i].md
			if s == "" {
				continue
			}
			if spans[i].kind != textSpan {
				return
			}
			if step > 0 {
				r, n := utf8.DecodeRuneInString(s)
				spans[i].md = "&#" + strconv.Itoa(int(r)) + ";" + s[n:]
			} else {
				r, n := utf8.DecodeLastRuneInString(s)
				spans[i].md = s[:len(s)-n] + "&#" + strconv.Itoa(int(r)) + ";"
			}
			return
		}
	}
	for i, s := range spans {
		switch s.kind {
		case openSpan:
			tildeApart(i)
			if r := after(i); r != 0 && unicode.IsSpace(r) {
				reference(i, 1)
			}
			if !isWord(after(i)) && !isApart(before(i)) {
				reference(i, -1)
			}
		case closeSpan:
			tildeApart(i)
			if r := before(i); r != 0 && unicode.IsSpace(r) {
				reference(i, -1)
			}
			if (!isWord(before(i)) || s.md[0] == '_') && !isApart(after(i)) {
				reference(i, 1)
			}
		}
	}
	var b strings.Builder
	for i, s := range spans {
		// Right before a link an exclamation mark would make a picture of it.
		if i+1 < len(spans) && spans[i+1].md == "[" && s.kind == textSpan && strings.HasSuffix(s.md, "!") {
			s.md = strings.TrimSuffix(s.md, "!") + `\!`
		}
		b.WriteString(s.md)
	}
	return b.String()
}

// isWord and isApart say what every reader takes for part of a word, and for
// none. They do not agree on emoji and the like, which are neither.
func isWord(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

func isApart(r rune) bool {
	return r == 0 || unicode.IsSpace(r) || unicode.IsPunct(r) || r < 128 && !isWord(r) && r > ' '
}

// image writes an image: ![alt](src "title").
func image(n *Node) string {
	alt, _ := n.Attr("alt").(string)
	src, _ := n.Attr("src").(string)
	title, _ := n.Attr("title").(string)
	return "![" + escape(strings.ReplaceAll(alt, "\n", " "), midLine) + closeMark(Mark{Type: "link", Attrs: map[string]any{"href": src, "title": title}})
}

var hrefEscape = regexp.MustCompile(`\\([!-/:-@\[-` + "`" + `{-~]|$)`)

// linkTitle escapes a link's or an image's title.
var linkTitle = strings.NewReplacer(`"`, `\"`, `\`, `\\`, "&", "&amp;", "\n", " ")

// imageAltOf is an image's alt text: the words between its brackets as
// written, with nothing but their escapes undone.
func imageAltOf(img *ast.Image, src []byte) string {
	start, stop := -1, -1
	_ = ast.Walk(img, func(k ast.Node, entering bool) (ast.WalkStatus, error) {
		if tx, ok := k.(*ast.Text); ok && entering {
			if start < 0 {
				start = tx.Segment.Start
			}
			stop = tx.Segment.Stop
		}
		return ast.WalkContinue, nil
	})
	if start < 0 {
		return ""
	}
	for start > 1 && (src[start-1] != '[' || src[start-2] != '!') {
		start--
	}
	for stop < len(src) && src[stop] != ']' {
		stop++
	}
	if start > stop {
		return ""
	}
	return decode(src[start:stop])
}

// delimited says whether any of these marks is written with Markdown's
// delimiters, which can't have spaces just inside them; the HTML ones can.
func delimited(marks []Mark) bool {
	for _, m := range marks {
		if m.Type != "highlight" && m.Type != "textStyle" {
			return true
		}
	}
	return false
}

func sortMarks(marks []Mark) {
	for i := 1; i < len(marks); i++ {
		for j := i; j > 0 && markOrder[marks[j].Type] < markOrder[marks[j-1].Type]; j-- {
			marks[j], marks[j-1] = marks[j-1], marks[j]
		}
	}
}

func hasCode(marks []Mark) bool {
	for _, m := range marks {
		if m.Type == "code" {
			return true
		}
	}
	return false
}

// codeSpan writes code between enough backticks that none inside ends it.
func codeSpan(s string) string {
	longest, run := 0, 0
	for _, r := range s {
		if r == '`' {
			run++
			longest = max(longest, run)
		} else {
			run = 0
		}
	}
	ticks := strings.Repeat("`", longest+1)
	if strings.HasPrefix(s, "`") || strings.HasSuffix(s, "`") || (strings.HasPrefix(s, " ") && strings.HasSuffix(s, " ") && strings.TrimSpace(s) != "") {
		s = " " + s + " "
	}
	return ticks + s + ticks
}

var (
	// What starts a block when it starts a line: a heading, a list item (the
	// editor's reader takes a number of any length for one), a quote, a
	// fence, or the line under a heading.
	blockStart = regexp.MustCompile(`^(#{1,6}(\s|$)|[-+*](\s|$)|\d+[.)](\s|$)|>|=+\s*$|` + "```|~~~" + `)`)
	// A line of dashes alone, or with what a table's second row holds: a
	// rule, the line under a heading, or a table.
	ruleLine = regexp.MustCompile(`^[:|\s]*-[-:|\s]*$`)
	// Hash marks at a heading's end, which close it.
	closingHashes = regexp.MustCompile(`(^|\s)(#+\s*)$`)
	escapable     = strings.NewReplacer(`\`, `\\`, "*", `\*`, "_", `\_`, "`", "\\`", "[", `\[`, "]", `\]`, "~", `\~`, "&", "&amp;", "<", "&lt;")
)

// place is where in a paragraph text goes: at the start of its first line,
// at the start of a later one, or within a line.
type place int

const (
	midLine place = iota
	firstLine
	nextLine
)

// escape writes text so Markdown reads it back as text. The white space a
// line starts with (a paragraph indented with Tab, say) would be dropped,
// or make the line code: its first character is written as a reference,
// which holds the rest in place, and which both readers undo.
func escape(s string, at place) string {
	lines := strings.Split(s, "\n")
	for i, l := range lines {
		l = escapable.Replace(l)
		if i > 0 {
			at = nextLine
		}
		if at != midLine {
			switch {
			case strings.HasPrefix(l, "\t"):
				l = "&#9;" + l[1:]
			case strings.HasPrefix(l, " "):
				l = "&#32;" + l[1:]
			case blockStart.MatchString(l):
				l = escapeStart(l)
			case at == nextLine && strings.HasPrefix(l, "#"):
				// Under a list item's first line the editor's reader takes any
				// hash mark for a heading.
				l = `\` + l
			case ruleLine.MatchString(l):
				l = strings.Replace(l, "-", `\-`, 1)
			}
		}
		lines[i] = l
	}
	return strings.Join(lines, "\n")
}

// escapeStart puts a backslash before the character that would start a block.
func escapeStart(l string) string {
	i := 0
	for i < len(l) && l[i] >= '0' && l[i] <= '9' {
		i++
	}
	if i > 0 {
		return l[:i] + `\` + l[i:]
	}
	return `\` + l
}

// Reading Markdown, into the structure the editor would read from it.

var reader = goldmark.New(
	goldmark.WithParser(parser.NewParser(
		parser.WithBlockParsers(blockParsers()...),
		parser.WithInlineParsers(inlineParsers()...),
		parser.WithParagraphTransformers(paragraphTransformers()...),
	)),
	goldmark.WithExtensions(extension.Strikethrough, tables{}, extension.TaskList),
)

// maxLineNesting is how many quotes and list items one line may open.
// The Markdown reader looks back along a line once for each it opens, so
// a line opening thousands would take time of their count squared.
const maxLineNesting = 64

// shallowLines escapes the marker that would open more than
// maxLineNesting quotes and list items on a line, so the rest of the line
// is text inside the deepest; it gives back md itself when no line does.
func shallowLines(md string) string {
	var out []byte
	done := 0 // how much of md is in out
	for start := 0; start < len(md); {
		end := strings.IndexByte(md[start:], '\n')
		if end < 0 {
			end = len(md)
		} else {
			end += start
		}
		if at := deepMarker(md[start:end]); at >= 0 {
			out = append(out, md[done:start+at]...)
			out = append(out, '\\')
			done = start + at
		}
		start = end + 1
	}
	if out == nil {
		return md
	}
	return string(append(out, md[done:]...))
}

// deepMarker is where in a line the marker opening one more than
// maxLineNesting quotes and list items is, at the escape that would
// make it text, or -1.
func deepMarker(line string) int {
	i, n := 0, 0
	for i < len(line) && i < 3 && line[i] == ' ' {
		i++
	}
	for i < len(line) {
		at := i
		var next int
		switch c := line[i]; {
		case c == '>':
			next = i + 1
		case c == '-' || c == '+' || c == '*':
			next = i + 1
			if next < len(line) && line[next] != ' ' && line[next] != '\t' {
				return -1
			}
		case c >= '0' && c <= '9':
			j := i
			for j < len(line) && j-i < 9 && line[j] >= '0' && line[j] <= '9' {
				j++
			}
			if j == len(line) || (line[j] != '.' && line[j] != ')') || (j+1 < len(line) && line[j+1] != ' ' && line[j+1] != '\t') {
				return -1
			}
			at, next = j, j+1
		default:
			return -1
		}
		if n == maxLineNesting {
			return at
		}
		n++
		for i = next; i < len(line) && (line[i] == ' ' || line[i] == '\t'); i++ {
		}
	}
	return -1
}

// Parse reads Markdown as a document.
func Parse(md string) *Node {
	src := []byte(shallowLines(md))
	root := reader.Parser().Parse(text.NewReader(src))
	doc := Doc()
	kids := children(root)
	doc.Content = readSeq(kids, src, true, true)
	if len(kids) > 0 {
		trailing := len(src) - len(bytes.TrimRight(src, "\n"))
		for range trailing / 2 {
			doc.Content = append(doc.Content, &Node{Type: "paragraph"})
		}
	}
	return doc
}

// children lists a node's blocks, but for link definitions, which say nothing.
func children(n ast.Node) []ast.Node {
	var out []ast.Node
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		if _, ok := c.(*ast.LinkReferenceDefinition); !ok {
			out = append(out, c)
		}
	}
	return out
}

// readSeq reads a run of sibling blocks, those written as markers among them
// (formatting.go). With blanks, blank lines beyond the usual one between
// blocks are empty paragraphs, one for each two, as the editor reads them;
// first says whether those before the first block count too.
func readSeq(kids []ast.Node, src []byte, blanks, first bool) []*Node {
	var out []*Node
	part := func(p []ast.Node) []*Node { return readSeq(p, src, blanks, false) }
	for i := 0; i < len(kids); {
		c := kids[i]
		if p := c.Pos(); blanks && p >= 0 {
			blank := blankLinesBefore(src, p)
			extra := 0
			switch {
			case i > 0:
				extra = max(0, (blank-1)/2)
			case first:
				extra = blank / 2
			}
			for range extra {
				out = append(out, &Node{Type: "paragraph"})
			}
		}
		if n, took := readFormatted(kids, i, src, part); n != nil {
			out = append(out, n)
			i += took
			continue
		}
		out = append(out, readBlock(c, src)...)
		i++
	}
	return out
}

// blankLinesBefore counts the blank lines just before the line holding pos.
func blankLinesBefore(src []byte, pos int) int {
	start := bytes.LastIndexByte(src[:pos], '\n') + 1
	n := 0
	for start > 0 {
		prevStart := bytes.LastIndexByte(src[:start-1], '\n') + 1
		if len(bytes.TrimSpace(src[prevStart:start-1])) != 0 {
			break
		}
		n++
		start = prevStart
	}
	return n
}

// readBlock reads a block as the editor does: as one node, none, or
// several (a list whose items are partly checklist items is split).
func readBlock(n ast.Node, src []byte) []*Node {
	if out := readOne(n, src); out != nil {
		return []*Node{out}
	}
	switch b := n.(type) {
	case *ast.List:
		return readList(b, src)
	case *extast.Table:
		return []*Node{readTable(b, src)}
	}
	return nil
}

func readOne(n ast.Node, src []byte) *Node {
	switch b := n.(type) {
	case *ast.Paragraph, *ast.TextBlock:
		content := imageMarkers(readInline(n, src))
		if isBlankText(content) {
			content = nil
		}
		return &Node{Type: "paragraph", Content: content}
	case *ast.Heading:
		return &Node{Type: "heading", Attrs: map[string]any{"level": int64(b.Level)}, Content: imageMarkers(readInline(n, src))}
	case *ast.ThematicBreak:
		return &Node{Type: "horizontalRule"}
	case *ast.FencedCodeBlock:
		node := codeBlock(b.Lines(), src)
		if lang := string(b.Language(src)); languagePattern.MatchString(lang) {
			node.Attrs = map[string]any{"language": lang}
		}
		return node
	case *ast.CodeBlock:
		return codeBlock(b.Lines(), src)
	case *ast.Blockquote:
		if c := readCallout(b, src); c != nil {
			return c
		}
		content := readBlocks(n, src)
		if len(content) == 0 {
			// The editor deletes a quote with nothing in it, and what holds it.
			content = []*Node{{Type: "paragraph"}}
		}
		return &Node{Type: "blockquote", Content: content}
	case *ast.HTMLBlock:
		var s strings.Builder
		for i := 0; i < b.Lines().Len(); i++ {
			seg := b.Lines().At(i)
			s.Write(seg.Value(src))
		}
		if b.HasClosure() {
			s.Write(b.ClosureLine.Value(src))
		}
		t := strings.TrimRight(s.String(), "\n")
		if t == "" {
			return nil
		}
		return &Node{Type: "paragraph", Content: []*Node{{Type: "text", Text: t}}}
	case *ast.LinkReferenceDefinition:
		return nil
	}
	return nil
}

func readBlocks(n ast.Node, src []byte) []*Node {
	return readSeq(children(n), src, false, false)
}

// readList reads a list. A bullet list's checklist items make checklists
// of their own, each run of them apart from the plain items around it; a
// numbered list has no checklist items, so its boxes stay text.
func readList(b *ast.List, src []byte) []*Node {
	var out []*Node
	var cur *Node
	for item := b.FirstChild(); item != nil; item = item.NextSibling() {
		box := checkBox(item, src)
		typ, itemType := "bulletList", "listItem"
		switch {
		case b.IsOrdered():
			typ = "orderedList"
		case box != nil:
			typ, itemType = "taskList", "taskItem"
		}
		// The editor reads a blank line between checklist items as the
		// end of one checklist and the start of another.
		apart := typ == "taskList" && item.PreviousSibling() != nil && blankBefore(item, src)
		if cur == nil || cur.Type != typ || apart {
			cur = &Node{Type: typ}
			if b.IsOrdered() && b.Start != 1 {
				cur.Attrs = map[string]any{"start": int64(b.Start)}
			}
			out = append(out, cur)
		}
		content := readItem(item, src)
		it := &Node{Type: itemType, Content: content}
		raw := rawBox(item, src)
		switch {
		case itemType == "taskItem":
			it.Attrs = map[string]any{"checked": box.IsChecked}
		case raw != "":
			// A box the editor does not read as one (in a numbered list,
			// or with nothing after it) is text.
			text := raw
			if first := content[0]; first.Type == "paragraph" {
				first.Content = append([]*Node{{Type: "text", Text: text}}, first.Content...)
				first.Content = Normalize(&Node{Type: "paragraph", Content: first.Content}).Content
			}
		}
		cur.Content = append(cur.Content, it)
	}
	return out
}

// holdsWords reports whether a list item holds more than an empty line.
func holdsWords(item *Node) bool {
	return len(item.Content) > 1 || len(item.Content) == 1 && (item.Content[0].Type != "paragraph" || len(item.Content[0].Content) > 0)
}

// beginsEmpty reports whether a list's first item is written as its marker
// alone, with what else it holds below.
func beginsEmpty(n *Node) bool {
	if n.Type != "bulletList" && n.Type != "orderedList" || len(n.Content) == 0 {
		return false
	}
	item := n.Content[0].Content
	if len(item) == 0 || item[0].Type != "paragraph" || len(item[0].Content) > 0 {
		return len(item) == 0
	}
	return len(item) == 1 || strings.HasSuffix(item[1].Type, "List")
}

// readItem reads what a list item holds. The editor's items begin with a
// paragraph, and it deletes one that does not, words and all: a heading is
// read as its words, with the divider that made it one, and anything else
// has an empty line before it.
func readItem(item ast.Node, src []byte) []*Node {
	content := readBlocks(item, src)
	if len(content) > 0 && content[0].Type == "paragraph" {
		return content
	}
	first := &Node{Type: "paragraph"}
	if len(content) == 0 || content[0].Type != "heading" {
		return append([]*Node{first}, content...)
	}
	if !isBlankText(content[0].Content) {
		first.Content = content[0].Content
	}
	out := []*Node{first}
	if h, ok := item.FirstChild().(*ast.Heading); ok && ruled(h, src) {
		out = append(out, &Node{Type: "horizontalRule"})
	}
	return append(out, content[1:]...)
}

// ruled reports whether a heading is one by a line of dashes under it.
func ruled(h *ast.Heading, src []byte) bool {
	if h.Level != 2 || h.Lines().Len() == 0 {
		return false
	}
	at := h.Lines().At(0).Start
	line := bytes.LastIndexByte(src[:at], '\n') + 1
	return !bytes.Contains(src[line:at], []byte("#"))
}

// checkBox is a list item's checkbox, if it starts with one the editor
// reads as a box: followed by a space or the end of the line, not the end
// of the text.
func checkBox(item ast.Node, src []byte) *extast.TaskCheckBox {
	first := item.FirstChild()
	if first == nil {
		return nil
	}
	box, _ := first.FirstChild().(*extast.TaskCheckBox)
	if box == nil || first.Lines().Len() == 0 {
		return box
	}
	// Lines lose their trailing spaces: look at the text itself.
	at := first.Lines().At(0).Start + 3
	if at >= len(src) || (src[at] != ' ' && src[at] != '\t' && src[at] != '\n' && src[at] != '\r') {
		return nil
	}
	return box
}

// rawBox is the text of the checkbox goldmark read at the start of a list
// item, as it was written, or "" if there is none.
func rawBox(item ast.Node, src []byte) string {
	first := item.FirstChild()
	if first == nil || first.Lines().Len() == 0 {
		return ""
	}
	if _, ok := first.FirstChild().(*extast.TaskCheckBox); !ok {
		return ""
	}
	seg := first.Lines().At(0)
	line := seg.Value(src)
	end := 3
	for end < len(line) && (line[end] == ' ' || line[end] == '\t') {
		end++
	}
	if end == len(line) {
		// Nothing follows on the line: the box is all the item says.
		return string(line[:3])
	}
	return string(line[:end])
}

// blankBefore says whether a blank line comes just before a list item.
func blankBefore(item ast.Node, src []byte) bool {
	first := item.FirstChild()
	if first == nil || first.Lines().Len() == 0 {
		return false
	}
	return blankLinesBefore(src, first.Lines().At(0).Start) > 0
}

// readTable reads a table: its header row's cells are headers, and each
// cell holds a paragraph and its column's alignment.
func readTable(t *extast.Table, src []byte) *Node {
	table := &Node{Type: "table"}
	for r := t.FirstChild(); r != nil; r = r.NextSibling() {
		kind := "tableCell"
		if _, ok := r.(*extast.TableHeader); ok {
			kind = "tableHeader"
		}
		row := &Node{Type: "tableRow"}
		for c := r.FirstChild(); c != nil; c = c.NextSibling() {
			cell := &Node{Type: kind, Content: readCell(c, src)}
			if tc, ok := c.(*extast.TableCell); ok {
				switch tc.Alignment {
				case extast.AlignLeft:
					cell.Attrs = map[string]any{"align": "left"}
				case extast.AlignCenter:
					cell.Attrs = map[string]any{"align": "center"}
				case extast.AlignRight:
					cell.Attrs = map[string]any{"align": "right"}
				}
			}
			row.Content = append(row.Content, cell)
		}
		table.Content = append(table.Content, row)
	}
	return table
}

var calloutLine = regexp.MustCompile(`^\[!((?i)note|tip|important|warning|caution)\][ \t]*$`)

// readCallout reads a quote whose first line is `[!NOTE]` (or another of
// GitHub's kinds) as a box, or returns nil.
func readCallout(q *ast.Blockquote, src []byte) *Node {
	para, ok := q.FirstChild().(*ast.Paragraph)
	if !ok || para.Lines().Len() == 0 {
		return nil
	}
	first := para.Lines().At(0)
	m := calloutLine.FindSubmatch(bytes.TrimRight(first.Value(src), "\r\n"))
	if m == nil {
		return nil
	}
	content := readBlocks(q, src)
	// The marker's line goes from the first paragraph, and the paragraph
	// with it when that was all it held.
	p := content[0]
	p.Content = readInline(para, src)
	for len(p.Content) > 0 {
		c := p.Content[0]
		if c.Type == "hardBreak" {
			p.Content = p.Content[1:]
			break
		}
		if i := strings.IndexByte(c.Text, '\n'); c.IsText() && i >= 0 {
			c.Text = c.Text[i+1:]
			if c.Text == "" {
				p.Content = p.Content[1:]
			}
			break
		}
		p.Content = p.Content[1:]
	}
	if len(p.Content) == 0 {
		content = content[1:]
	} else if isBlankText(p.Content) {
		p.Content = nil
	} else {
		p.Content = imageMarkers(p.Content)
	}
	if len(content) == 0 {
		content = []*Node{{Type: "paragraph"}}
	}
	return &Node{Type: "callout", Attrs: map[string]any{"kind": strings.ToLower(string(m[1]))}, Content: content}
}

func codeBlock(lines *text.Segments, src []byte) *Node {
	var s strings.Builder
	for i := 0; i < lines.Len(); i++ {
		seg := lines.At(i)
		s.Write(seg.Value(src))
	}
	body := strings.TrimSuffix(s.String(), "\n")
	node := &Node{Type: "codeBlock"}
	if body != "" {
		node.Content = []*Node{{Type: "text", Text: body}}
	}
	return node
}

// isBlankText says whether a paragraph holds only a no-break space, which
// is how the editor writes an empty one.
func isBlankText(content []*Node) bool {
	if len(content) != 1 || !content[0].IsText() || len(content[0].Marks) > 0 {
		return false
	}
	return strings.Trim(content[0].Text, "  ") == "" && strings.Contains(content[0].Text, " ")
}

// htmlMarks are the inline HTML tags read as marks.
var htmlMarks = map[string]string{
	"u": "underline", "em": "italic", "i": "italic", "strong": "bold", "b": "bold",
	"s": "strike", "del": "strike", "strike": "strike", "code": "code",
}

var htmlTag = regexp.MustCompile(`^<(/?)([a-zA-Z]+)\s*/?>$`)

// readCell reads a table cell, where the editor reads HTML as text, but for a
// line break: two of them begin a new paragraph.
func readCell(n ast.Node, src []byte) []*Node {
	var out []*Node
	var line []*Node
	end := func() {
		content := imageMarkers(line)
		if isBlankText(content) {
			content = nil
		}
		out, line = append(out, &Node{Type: "paragraph", Content: content}), nil
	}
	content := readInlineIn(n, src, true)
	for i := 0; i < len(content); i++ {
		if content[i].Type == "hardBreak" && i+1 < len(content) && content[i+1].Type == "hardBreak" {
			end()
			i++
			continue
		}
		line = append(line, content[i])
	}
	end()
	return out
}

func readInline(n ast.Node, src []byte) []*Node {
	return readInlineIn(n, src, false)
}

func readInlineIn(n ast.Node, src []byte, cell bool) []*Node {
	var out []*Node
	var marks []Mark
	// The last text node's text, gathered here rather than added to it piece
	// by piece, which would copy it again for every piece.
	var tail strings.Builder
	flush := func() {
		if last := len(out) - 1; last >= 0 && out[last].IsText() && tail.Len() > 0 {
			out[last].Text = tail.String()
		}
		tail.Reset()
	}
	add := func(s string) {
		if s == "" {
			return
		}
		ms := append([]Mark(nil), marks...)
		if last := len(out) - 1; last >= 0 && out[last].IsText() && sameMarks(normalMarks(out[last].Marks), normalMarks(ms)) {
			if tail.Len() == 0 {
				tail.WriteString(out[last].Text)
			}
			tail.WriteString(s)
			return
		}
		flush()
		out = append(out, &Node{Type: "text", Text: s, Marks: ms})
	}
	push := func(n *Node) {
		flush()
		out = append(out, n)
	}
	var walk func(ast.Node)
	walk = func(n ast.Node) {
		closes := closingTags(n, src)
		for c := n.FirstChild(); c != nil; c = c.NextSibling() {
			switch t := c.(type) {
			case *ast.Text:
				add(decode(t.Segment.Value(src)))
				switch {
				case t.HardLineBreak():
					push(&Node{Type: "hardBreak"})
				case t.SoftLineBreak():
					add("\n")
				}
			case *ast.String:
				add(string(t.Value))
			case *ast.CodeSpan:
				var s strings.Builder
				for k := t.FirstChild(); k != nil; k = k.NextSibling() {
					if tx, ok := k.(*ast.Text); ok {
						s.Write(tx.Segment.Value(src))
					}
				}
				marks = append(marks, Mark{Type: "code"})
				add(s.String())
				marks = marks[:len(marks)-1]
			case *ast.Emphasis:
				name := "italic"
				if t.Level == 2 {
					name = "bold"
				}
				marks = append(marks, Mark{Type: name})
				walk(t)
				marks = marks[:len(marks)-1]
			case *extast.Strikethrough:
				marks = append(marks, Mark{Type: "strike"})
				walk(t)
				marks = marks[:len(marks)-1]
			case *ast.Link:
				attrs := map[string]any{"href": string(util.UnescapePunctuations(t.Destination))}
				if len(t.Title) > 0 {
					attrs["title"] = decode(t.Title)
				}
				marks = append(marks, Mark{Type: "link", Attrs: attrs})
				walk(t)
				marks = marks[:len(marks)-1]
			case *ast.AutoLink:
				url := string(t.URL(src))
				marks = append(marks, Mark{Type: "link", Attrs: map[string]any{"href": url}})
				add(string(t.Label(src)))
				marks = marks[:len(marks)-1]
			case *ast.Image:
				// Images take no marks, not even a link around them.
				attrs := map[string]any{"src": string(util.UnescapePunctuations(t.Destination)), "alt": imageAltOf(t, src)}
				if len(t.Title) > 0 {
					attrs["title"] = decode(t.Title)
				}
				push(&Node{Type: "image", Attrs: attrs})
			case *extast.TaskCheckBox:
				// Read by the list.
			case *ast.RawHTML:
				raw := rawText(t, src)
				// A highlight or a font and size, read only when closed later, as the editor does.
				if mark, closing, ok := readHTMLMark(raw); ok && closes.later(c, closing) {
					marks = append(marks, mark)
					continue
				}
				if want := htmlCloses[strings.ToLower(raw)]; want != "" {
					found := false
					for i := len(marks) - 1; i >= 0 && !found; i-- {
						if marks[i].Type == want {
							marks = append(marks[:i], marks[i+1:]...)
							found = true
						}
					}
					if found {
						continue
					}
				}
				m := htmlTag.FindStringSubmatch(raw)
				name := ""
				if m != nil {
					name = strings.ToLower(m[2])
				}
				switch {
				case cell && name != "br" && name != "u":
					add(raw)
				case name == "br":
					push(&Node{Type: "hardBreak"})
				case htmlMarks[name] != "" && m[1] == "":
					marks = append(marks, Mark{Type: htmlMarks[name]})
				case htmlMarks[name] != "" && m[1] == "/":
					for i := len(marks) - 1; i >= 0; i-- {
						if marks[i].Type == htmlMarks[name] {
							marks = append(marks[:i], marks[i+1:]...)
							break
						}
					}
				default:
					add(raw)
				}
			default:
				walk(c)
			}
		}
	}
	walk(n)
	flush()
	return out
}

// decode undoes Markdown's escapes and the entities the editor reads: the
// few HTML needs, numeric references, and the no-break space. What is escaped begins no
// entity: \&nbsp; is those six characters.
func decode(b []byte) string {
	return escapeOrEntity.ReplaceAllStringFunc(string(b), func(at string) string {
		if at[0] == '\\' {
			return at[1:]
		}
		return entities.Replace(string(util.ResolveNumericReferences([]byte(at))))
	})
}

var escapeOrEntity = regexp.MustCompile("\\\\[!-/:-@\\[-`{-~]|&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|amp|lt|gt|quot|apos|nbsp);")

var entities = strings.NewReplacer("&amp;", "&", "&lt;", "<", "&gt;", ">", "&quot;", `"`, "&apos;", "'", "&nbsp;", " ")
