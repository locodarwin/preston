package ydoc

import (
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// breakAfterBackslash reads a hard line break after a backslash of the
// text's own: three at the end of a line, or five, and so on. goldmark takes
// a line for one that ends in a hard break only if a single backslash does,
// and otherwise joins the lines and reads the start of the next as escaped.
// This takes such a line's backslashes two at a time, until the one that is
// the break is left to goldmark.
type breakAfterBackslash struct{}

func (breakAfterBackslash) Trigger() []byte { return []byte{'\\'} }

func (breakAfterBackslash) Parse(_ ast.Node, block text.Reader, _ parser.Context) ast.Node {
	line, at := block.PeekLine()
	n := 0
	for n < len(line) && line[n] == '\\' {
		n++
	}
	if end := string(line[n:]); n < 3 || n%2 == 0 || end != "\n" && end != "\r\n" {
		return nil
	}
	block.Advance(2)
	return ast.NewTextSegment(text.NewSegment(at.Start, at.Start+2))
}

// breaksFirst puts breakAfterBackslash before the parsers there are.
func breaksFirst(ps []util.PrioritizedValue) []util.PrioritizedValue {
	return append(ps, util.Prioritized(breakAfterBackslash{}, 50))
}
