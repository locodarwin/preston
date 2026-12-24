package ydoc

import (
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// listParser reads lists as goldmark does, but for a list of another kind
// right under an item's empty first line ("1." and then "   - inner"): goldmark
// ends the outer list there, and the inner one belongs in the item, as the
// editor writes and reads it.
type listParser struct{ parser.BlockParser }

// blankIn is the item under whose empty first line a blank one was seen:
// what comes below that is not in it.
var blankIn = parser.NewContextKey()

func (p listParser) Continue(node ast.Node, r text.Reader, pc parser.Context) parser.State {
	item, ok := node.LastChild().(*ast.ListItem)
	if !ok || item.ChildCount() > 0 {
		return p.BlockParser.Continue(node, r, pc)
	}
	line, _ := r.PeekLine()
	if util.IsBlank(line) {
		pc.Set(blankIn, item)
		return p.BlockParser.Continue(node, r, pc)
	}
	indent, _ := util.IndentWidth(line, r.LineOffset())
	if indent >= item.Offset && pc.Get(blankIn) != item {
		return parser.Continue | parser.HasChildren
	}
	return p.BlockParser.Continue(node, r, pc)
}

// blockParsers is goldmark's own, with the lists read as above.
func blockParsers() []util.PrioritizedValue {
	out := parser.DefaultBlockParsers()
	for i, p := range out {
		if p.Value == parser.NewListParser() {
			out[i].Value = listParser{parser.NewListParser()}
		}
	}
	return out
}
