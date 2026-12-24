package ydoc

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/util"
)

// The formatting beyond Markdown: what Markdown
// can't say is written as an HTML comment marker or a little HTML that other
// Markdown apps show as plain words. web/src/lib/docs/formatting.ts writes and
// reads the same, and shared/doc-vectors.json holds the two together.

// The names each kind of formatting may take. The app's lists match.
// ImageSizes are a drawing's sizes; an image may be any whole percent from
// ImageMin to 100 (ImageSize).
var (
	HighlightColors = []string{"yellow", "green", "blue", "pink", "red", "orange", "purple", "gray"}
	NoteFonts       = []string{"inter", "nunito", "source-serif", "jetbrains-mono", "system-sans", "system-serif", "system-mono"}
	WordSizes       = []string{"small", "large", "huge"}
	NoteSizes       = []string{"small", "large"}
	ColumnLayouts   = map[int][]string{2: {"1:1", "2:1", "1:2"}, 3: {"1:1:1"}}
	ImageSizes      = []int64{25, 50, 75, 100}
	ImageSides      = []string{"left", "center", "right"}
)

// ImageMin is the narrowest an image may be, as a percent of its column.
const ImageMin = 10

// ImageSize says whether a size is one an image may have: a whole percent
// from ImageMin to 100 of the column it sits in.
func ImageSize(size int64) bool {
	return size >= ImageMin && size <= 100
}

var (
	markOpen     = regexp.MustCompile(`^<mark data-color="(yellow|green|blue|pink|red|orange|purple|gray)">$`)
	spanOpen     = regexp.MustCompile(`^<span(?: data-font="(inter|nunito|source-serif|jetbrains-mono|system-sans|system-serif|system-mono)")?(?: data-size="(small|large|huge)")?>$`)
	columnsStart = regexp.MustCompile(`^<!-- preston:columns(?: (1:1|2:1|1:2|1:1:1))? -->$`)
	foldStart    = regexp.MustCompile(`^<details( open)?>\n<summary>(.*)</summary>$`)
	noteMarker   = regexp.MustCompile(`^<!-- preston:note(?: font=(inter|nunito|source-serif|jetbrains-mono|system-sans|system-serif|system-mono))?(?: size=(small|large))? -->$`)
	// An image's size (auto for "As it is"), its side, if it has one, and its
	// caption, when it is not alone in a paragraph.
	imageMarker = regexp.MustCompile(`^<!-- preston:image (100|[1-9][0-9]|auto)(?: (left|center|right))?(?: "([^"<>\n]*)")? -->`)
	// A cell of a table written with markers: whether it is a header, its
	// alignment, and the columns and rows it takes when more than one.
	cellMarker = regexp.MustCompile(`^<!-- preston:cell( header)?(?: (left|center|right))?(?: ([1-9][0-9]{0,2})x([1-9][0-9]{0,2}))? -->$`)
	// A drawing in a note, at a share of the note's width (all of it when none).
	drawingMarker = regexp.MustCompile(`^<!-- preston:drawing ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?: (25|50|75|100))? -->$`)
)

const (
	columnMarker = "<!-- preston:column -->"
	columnsEnd   = "<!-- preston:end -->"
	foldEnd      = "</details>"
	tableStart   = "<!-- preston:table -->"
	rowMarker    = "<!-- preston:row -->"
	tableEnd     = "<!-- preston:table-end -->"
)

// htmlMarkOpen is the tag that opens a highlight or a font and size, or "".
func htmlMarkOpen(m Mark) string {
	switch m.Type {
	case "highlight":
		color, _ := m.Attrs["color"].(string)
		if !slices.Contains(HighlightColors, color) {
			color = HighlightColors[0]
		}
		return `<mark data-color="` + color + `">`
	case "textStyle":
		font, _ := m.Attrs["font"].(string)
		size, _ := m.Attrs["size"].(string)
		var attrs string
		if slices.Contains(NoteFonts, font) {
			attrs += ` data-font="` + font + `"`
		}
		if slices.Contains(WordSizes, size) {
			attrs += ` data-size="` + size + `"`
		}
		if attrs == "" {
			return ""
		}
		return "<span" + attrs + ">"
	}
	return ""
}

func htmlMarkClose(m Mark) string {
	switch {
	case htmlMarkOpen(m) == "":
		return ""
	case m.Type == "highlight":
		return "</mark>"
	case m.Type == "textStyle":
		return "</span>"
	}
	return ""
}

// readHTMLMark reads a tag that opens a highlight or a font and size.
func readHTMLMark(raw string) (Mark, string, bool) {
	if m := markOpen.FindStringSubmatch(raw); m != nil {
		return Mark{Type: "highlight", Attrs: map[string]any{"color": m[1]}}, "</mark>", true
	}
	if m := spanOpen.FindStringSubmatch(raw); m != nil && (m[1] != "" || m[2] != "") {
		attrs := map[string]any{"font": nil, "size": nil}
		if m[1] != "" {
			attrs["font"] = m[1]
		}
		if m[2] != "" {
			attrs["size"] = m[2]
		}
		return Mark{Type: "textStyle", Attrs: attrs}, "</span>", true
	}
	return Mark{}, "", false
}

// rawText is an inline HTML node's text.
func rawText(t *ast.RawHTML, src []byte) string {
	var s strings.Builder
	for i := 0; i < t.Segments.Len(); i++ {
		seg := t.Segments.At(i)
		s.Write(seg.Value(src))
	}
	return s.String()
}

// tagsAfter is where the tags among a node's children are, worked out once
// for all of them: looking along the later siblings for each tag that
// opens would take time of their count squared.
type tagsAfter struct {
	index map[ast.Node]int // each raw tag's place among the children
	raw   []string         // each child's text, if a raw tag
	last  map[string]int   // per closing tag asked about, its last place
}

func closingTags(n ast.Node, src []byte) *tagsAfter {
	t := &tagsAfter{index: map[ast.Node]int{}, last: map[string]int{}}
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		raw := ""
		if r, ok := c.(*ast.RawHTML); ok {
			t.index[c] = len(t.raw)
			raw = rawText(r, src)
		}
		t.raw = append(t.raw, raw)
	}
	return t
}

// later says whether a tag that opens is closed by a later sibling, as the
// editor reads such a tag only when it is.
func (t *tagsAfter) later(c ast.Node, closing string) bool {
	last, ok := t.last[closing]
	if !ok {
		last = -1
		for k := len(t.raw) - 1; k >= 0; k-- {
			if t.raw[k] != "" && strings.EqualFold(t.raw[k], closing) {
				last = k
				break
			}
		}
		t.last[closing] = last
	}
	return last > t.index[c]
}

// htmlBlockText is an HTML block's text, its lines joined and trimmed.
func htmlBlockText(b *ast.HTMLBlock, src []byte) string {
	var s strings.Builder
	for i := 0; i < b.Lines().Len(); i++ {
		seg := b.Lines().At(i)
		s.Write(seg.Value(src))
	}
	if b.HasClosure() {
		s.Write(b.ClosureLine.Value(src))
	}
	return strings.TrimRight(strings.ReplaceAll(s.String(), "\r\n", "\n"), " \t\n")
}

func blockText(n ast.Node, src []byte) string {
	if b, ok := n.(*ast.HTMLBlock); ok {
		return htmlBlockText(b, src)
	}
	return ""
}

// markerMatch is where a columns, table or fold marker's end is, as a distance
// from it (-1 for none), and for columns and tables where the markers between
// its columns, or of its rows and cells, are. Distances hold in any run of the blocks it is in, as columns
// and folds are read from runs of their siblings.
type markerMatch struct {
	end      int
	dividers []int
}

var matchAttr = []byte("preston-match")

// matchOf is the match of the marker at kids[i], worked out for every marker
// from there on at once and kept on each: a marker that never ends would
// otherwise send each one before it looking along the rest of the document.
// A marker's end is the first after it that no marker opened since takes.
func matchOf(kids []ast.Node, i int, src []byte) *markerMatch {
	if m, ok := kids[i].Attribute(matchAttr); ok {
		return m.(*markerMatch)
	}
	var cols, folds, tables []int
	open := func(j int) {
		kids[j].SetAttribute(matchAttr, &markerMatch{end: -1})
	}
	at := func(j int) *markerMatch {
		m, _ := kids[j].Attribute(matchAttr)
		return m.(*markerMatch)
	}
	for j := i; j < len(kids); j++ {
		t := blockText(kids[j], src)
		switch {
		case t == "":
		case columnsStart.MatchString(t):
			open(j)
			cols = append(cols, j)
		case t == columnsEnd && len(cols) > 0:
			s := cols[len(cols)-1]
			cols = cols[:len(cols)-1]
			at(s).end = j - s
		case t == columnMarker && len(cols) > 0:
			s := cols[len(cols)-1]
			at(s).dividers = append(at(s).dividers, j-s)
		case t == tableStart:
			open(j)
			tables = append(tables, j)
		case t == tableEnd && len(tables) > 0:
			s := tables[len(tables)-1]
			tables = tables[:len(tables)-1]
			at(s).end = j - s
		case len(tables) > 0 && (t == rowMarker || cellMarker.MatchString(t)):
			s := tables[len(tables)-1]
			at(s).dividers = append(at(s).dividers, j-s)
		case foldStart.MatchString(t):
			open(j)
			folds = append(folds, j)
		case t == foldEnd && len(folds) > 0:
			s := folds[len(folds)-1]
			folds = folds[:len(folds)-1]
			at(s).end = j - s
		}
	}
	return at(i)
}

// readFormatted reads, from the blocks starting at kids[i], one of the blocks
// written as markers: columns, a table, a foldable section, a view or a note's style.
// It returns the node and how many blocks it took, or nil.
func readFormatted(kids []ast.Node, i int, src []byte, read func([]ast.Node) []*Node) (*Node, int) {
	text := blockText(kids[i], src)
	if text == "" {
		return nil, 0
	}
	if m := columnsStart.FindStringSubmatch(text); m != nil {
		match := matchOf(kids, i, src)
		if match.end < 0 || i+match.end >= len(kids) {
			return nil, 0
		}
		j := i + match.end
		parts, from := [][]ast.Node{}, i+1
		for _, d := range match.dividers {
			parts = append(parts, kids[from:i+d])
			from = i + d + 1
		}
		parts = append(parts, kids[from:j])
		if len(parts) < 2 {
			return nil, 0
		}
		layout := m[1]
		if layouts := layoutsOf(len(parts)); !slices.Contains(layouts, layout) {
			layout = layouts[0]
		}
		cols := &Node{Type: "columns", Attrs: map[string]any{"layout": layout}}
		for _, p := range parts {
			content := read(p)
			if len(content) == 0 {
				content = []*Node{{Type: "paragraph"}}
			}
			cols.Content = append(cols.Content, &Node{Type: "column", Content: content})
		}
		return cols, j - i + 1
	}
	if text == tableStart {
		return readRichTable(kids, i, src, read)
	}
	if m := foldStart.FindStringSubmatch(text); m != nil {
		match := matchOf(kids, i, src)
		if match.end < 0 || i+match.end >= len(kids) {
			return nil, 0
		}
		j := i + match.end
		content := read(kids[i+1 : j])
		if len(content) == 0 {
			content = []*Node{{Type: "paragraph"}}
		}
		title := &Node{Type: "foldTitle"}
		if s := entities.Replace(string(util.ResolveNumericReferences([]byte(m[2])))); s != "" {
			title.Content = []*Node{{Type: "text", Text: s}}
		}
		fold := &Node{Type: "fold", Attrs: map[string]any{"open": m[1] != ""}, Content: append([]*Node{title}, content...)}
		return fold, j - i + 1
	}
	if m := drawingMarker.FindStringSubmatch(text); m != nil {
		drawing := &Node{Type: "drawingEmbed", Attrs: map[string]any{"id": m[1], "name": "", "src": "", "size": nil}}
		if m[2] != "" {
			size, _ := strconv.ParseInt(m[2], 10, 64)
			drawing.Attrs["size"] = size
		}
		// The picture of it, for other apps, on the line right after.
		if i+1 < len(kids) {
			if p, ok := kids[i+1].(*ast.Paragraph); ok && p.Lines().Len() == 1 && blankLinesBefore(src, p.Lines().At(0).Start) == 0 {
				if content := readInline(p, src); len(content) == 1 && content[0].Type == "image" {
					drawing.Attrs["src"], _ = content[0].Attr("src").(string)
					alt, _ := content[0].Attr("alt").(string)
					drawing.Attrs["name"] = alt
					return drawing, 2
				}
			}
		}
		return drawing, 1
	}
	if m := noteMarker.FindStringSubmatch(text); m != nil {
		style := &Node{Type: "noteStyle", Attrs: map[string]any{"font": nil, "size": nil}}
		if m[1] != "" {
			style.Attrs["font"] = m[1]
		}
		if m[2] != "" {
			style.Attrs["size"] = m[2]
		}
		return style, 1
	}
	return nil, 0
}

// readRichTable reads a table written with markers (richTable), or nil if
// anything in it stands outside its cells.
func readRichTable(kids []ast.Node, i int, src []byte, read func([]ast.Node) []*Node) (*Node, int) {
	match := matchOf(kids, i, src)
	if match.end < 0 || i+match.end >= len(kids) {
		return nil, 0
	}
	marks := append(slices.Clone(match.dividers), match.end)
	if marks[0] != 1 {
		return nil, 0
	}
	table := &Node{Type: "table"}
	for k, d := range marks[:len(marks)-1] {
		between := kids[i+d+1 : i+marks[k+1]]
		m := cellMarker.FindStringSubmatch(blockText(kids[i+d], src))
		if m == nil {
			if len(between) > 0 {
				return nil, 0
			}
			table.Content = append(table.Content, &Node{Type: "tableRow"})
			continue
		}
		if len(table.Content) == 0 {
			return nil, 0
		}
		cell := &Node{Type: "tableCell", Attrs: map[string]any{}, Content: read(between)}
		if m[1] != "" {
			cell.Type = "tableHeader"
		}
		if m[2] != "" {
			cell.Attrs["align"] = m[2]
		}
		if m[3] != "" {
			cell.Attrs["colspan"], _ = strconv.ParseInt(m[3], 10, 64)
			cell.Attrs["rowspan"], _ = strconv.ParseInt(m[4], 10, 64)
		}
		if len(cell.Content) == 0 {
			cell.Content = []*Node{{Type: "paragraph"}}
		}
		row := table.Content[len(table.Content)-1]
		row.Content = append(row.Content, cell)
	}
	if len(table.Content) == 0 {
		return nil, 0
	}
	return table, match.end + 1
}

// imageMarkers reads the marker after an image, its size and side, and the
// italic line under an image alone in its paragraph that has a marker, its
// caption.
func imageMarkers(content []*Node) []*Node {
	marked := map[*Node]bool{}
	for i := 0; i+1 < len(content); i++ {
		img, next := content[i], content[i+1]
		if img.Type != "image" || !next.IsText() || len(next.Marks) > 0 {
			continue
		}
		m := imageMarker.FindStringSubmatch(next.Text)
		if m == nil {
			continue
		}
		var size, side any
		if m[1] != "auto" {
			size, _ = strconv.ParseInt(m[1], 10, 64)
		}
		if m[2] != "" {
			side = m[2]
		}
		img.Attrs = withAttrs(img.Attrs, map[string]any{"size": size, "side": side})
		if m[3] != "" {
			// It is written as HTML is, where a backslash is one.
			img.Attrs["caption"] = entities.Replace(string(util.ResolveNumericReferences([]byte(m[3]))))
		}
		marked[img] = true
		next.Text = next.Text[len(m[0]):]
		if next.Text == "" {
			content = append(content[:i+1], content[i+2:]...)
		}
	}
	if len(content) == 3 && content[0].Type == "image" && marked[content[0]] &&
		content[1].IsText() && content[1].Text == "\n" && len(content[1].Marks) == 0 &&
		content[2].IsText() && len(content[2].Marks) == 1 && content[2].Marks[0].Type == "italic" {
		content[0].Attrs = withAttrs(content[0].Attrs, map[string]any{"caption": content[2].Text})
		content = content[:1]
	}
	return content
}

func withAttrs(a, more map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range a {
		out[k] = v
	}
	for k, v := range more {
		out[k] = v
	}
	return out
}

// layoutsOf are the widths there are for so many columns, the usual first. Nobody can make
// more than three in the app, but a text that has them keeps them, two by two.
func layoutsOf(count int) []string {
	if layouts, ok := ColumnLayouts[count]; ok {
		return layouts
	}
	return []string{"1:1"}
}

// Writing.

// formatted writes a block written as markers, and reports whether it was one.
func formatted(n *Node) (string, bool) {
	switch n.Type {
	case "columns":
		layout, _ := n.Attr("layout").(string)
		marker := "<!-- preston:columns -->"
		if layouts := layoutsOf(len(n.Content)); layout != layouts[0] && slices.Contains(layouts, layout) {
			marker = "<!-- preston:columns " + layout + " -->"
		}
		parts := make([]string, 0, len(n.Content))
		for _, col := range n.Content {
			parts = append(parts, strings.Join(blocks(col.Content), "\n\n"))
		}
		return marker + "\n\n" + strings.Join(parts, "\n\n"+columnMarker+"\n\n") + "\n\n" + columnsEnd, true
	case "fold":
		open := "<details>"
		if on, _ := n.Attr("open").(bool); on {
			open = "<details open>"
		}
		title := ""
		var body []*Node
		for _, c := range n.Content {
			if c.Type == "foldTitle" {
				title = plain(c.Content)
			} else {
				body = append(body, c)
			}
		}
		inner := strings.Join(blocks(body), "\n\n")
		if inner == "" {
			inner = "&nbsp;"
		}
		return open + "\n<summary>" + htmlText.Replace(strings.ReplaceAll(title, "\n", " ")) + "</summary>\n\n" + inner + "\n\n" + foldEnd, true
	case "drawingEmbed":
		id, _ := n.Attr("id").(string)
		marker := "<!-- preston:drawing " + strings.ToLower(id) + " -->"
		if !drawingMarker.MatchString(marker) {
			return "", true
		}
		if size, _ := n.Attr("size").(int64); slices.Contains(ImageSizes, size) && size != 100 {
			marker = "<!-- preston:drawing " + strings.ToLower(id) + " " + strconv.FormatInt(size, 10) + " -->"
		}
		src, _ := n.Attr("src").(string)
		if src == "" {
			return marker, true
		}
		name, _ := n.Attr("name").(string)
		name = strings.TrimSpace(name)
		return marker + "\n" + inline([]*Node{{Type: "image", Attrs: map[string]any{"src": src, "alt": name, "title": nil}}}, inParagraph), true
	case "noteStyle":
		font, _ := n.Attr("font").(string)
		size, _ := n.Attr("size").(string)
		var attrs string
		if slices.Contains(NoteFonts, font) {
			attrs += " font=" + font
		}
		if slices.Contains(NoteSizes, size) {
			attrs += " size=" + size
		}
		if attrs == "" {
			return "", true
		}
		return "<!-- preston:note" + attrs + " -->", true
	}
	return "", false
}

// spanOf is how many columns and rows a cell takes.
func spanOf(cell *Node) (cols, rows int64) {
	size := func(name string) int64 {
		if n, ok := number(cell.Attr(name)).(int64); ok && n > 1 && n < 1000 {
			return n
		}
		return 1
	}
	return size("colspan"), size("rowspan")
}

// needsMarkers reports whether a table holds what Markdown's own cannot: more
// in a cell than lines of text, or a cell that takes several columns or rows.
func needsMarkers(table *Node) bool {
	for _, row := range table.Content {
		for _, cell := range row.Content {
			if cols, rows := spanOf(cell); cols > 1 || rows > 1 {
				return true
			}
			if _, ok := cellLine(cell); !ok {
				return true
			}
		}
	}
	return false
}

// richTable writes a table with a marker before each row and each cell, and
// what a cell holds as blocks.
func richTable(table *Node) string {
	out := []string{tableStart}
	for _, row := range table.Content {
		out = append(out, rowMarker)
		for _, cell := range row.Content {
			attrs := ""
			if cell.Type == "tableHeader" {
				attrs += " header"
			}
			if align, _ := cell.Attr("align").(string); slices.Contains(ImageSides, align) {
				attrs += " " + align
			}
			if cols, rows := spanOf(cell); cols > 1 || rows > 1 {
				attrs += " " + strconv.FormatInt(cols, 10) + "x" + strconv.FormatInt(rows, 10)
			}
			out = append(out, "<!-- preston:cell"+attrs+" -->")
			if len(cell.Content) != 1 || cell.Content[0].Type != "paragraph" || len(cell.Content[0].Content) > 0 {
				out = append(out, blocks(cell.Content)...)
			}
		}
	}
	return strings.Join(append(out, tableEnd), "\n\n")
}

var htmlText = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

// imageExtras is the marker after an image: the size and side it gives,
// either left out where the image has none ("auto" for no size, when it has
// a side or a caption), as the editor writes it. Nothing for an image with
// neither and no caption. The caption of one alone in its paragraph is the
// line under it, and any other's is in the marker.
func imageExtras(n *Node, alone bool) string {
	if n.Attr("size") == nil && n.Attr("side") == nil && captionOf(n) == "" {
		return ""
	}
	// Any value at all counts as given, as the editor has it; one an image
	// can't have is written as the whole width, or the middle.
	s := "auto"
	if n.Attr("size") != nil {
		size, _ := n.Attr("size").(int64)
		if !ImageSize(size) {
			size = 100
		}
		s = strconv.FormatInt(size, 10)
	}
	if n.Attr("side") != nil {
		side, _ := n.Attr("side").(string)
		if !slices.Contains(ImageSides, side) {
			side = "center"
		}
		s += " " + side
	}
	if c := captionOf(n); c != "" && !alone {
		s += ` "` + captionText.Replace(c) + `"`
	}
	return "<!-- preston:image " + s + " -->"
}

// captionText writes a caption where neither its quotes nor its dashes can end
// the marker it is in.
var captionText = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "-", "&#45;", "|", "&#124;")

func captionOf(img *Node) string {
	c, _ := img.Attr("caption").(string)
	return strings.TrimSpace(strings.ReplaceAll(c, "\n", " "))
}

// caption is the line under an image alone in its paragraph.
func caption(content []*Node) string {
	if len(content) != 1 || content[0].Type != "image" {
		return ""
	}
	c := captionOf(content[0])
	if c == "" {
		return ""
	}
	return "\n" + inline([]*Node{{Type: "text", Text: c, Marks: []Mark{{Type: "italic"}}}}, inParagraph)
}

// htmlCloses are the tags that close a highlight or a font and size.
var htmlCloses = map[string]string{"</mark>": "highlight", "</span>": "textStyle"}
