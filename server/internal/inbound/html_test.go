package inbound

import (
	"strings"
	"testing"
	"time"

	"github.com/locodarwin/preston/server/internal/ydoc"
)

// asNote is HTML as the Markdown of the note it makes, with cid:here the one picture.
func asNote(source string) (string, int) {
	r := &reader{picture: func(src string) string {
		if src == "cid:here" {
			return "/api/v1/notebooks/n/attachments/a/file"
		}
		return ""
	}}
	return ydoc.Markdown(ydoc.Doc(r.readHTML(source)...)), r.away
}

func TestHTMLAsANote(t *testing.T) {
	for name, x := range map[string]struct{ in, want string }{
		"words and marks": {`<p>One <b>two</b> <i>three</i>  <s>four</s><span style="font-weight:700"> five</span>.</p>`,
			"One **two** *three* ~~four~~ **five**."},
		"a mail program's lines": {`<div dir="ltr"><div>First</div><div>Second</div><div><br></div><div>Third</div></div>`, "First\n\nSecond\n\nThird"},
		"breaks":                 {`One<br>two<br><br>three`, "One\\\ntwo\n\nthree"},
		"a heading and a list":   {`<h2><b>Plan</b></h2><ul><li>One<ul><li>Under</li></ul></li><li><p>Two</p></li></ul>`, "## Plan\n\n- One\n  - Under\n- Two"},
		"a quote":                {`<blockquote><p>Said</p></blockquote>`, "> Said"},
		"a link":                 {`<a href="https://example.com/x">See this</a>`, "[See this](https://example.com/x)"},
		"a table": {`<table><tr><th>Item</th><th>Cost</th></tr><tr><td>Nails</td><td>4</td></tr></table>`,
			"| Item | Cost |\n| --- | --- |\n| Nails | 4 |"},
		"a table that is a layout": {`<table><tr><td><table><tr><td>Hello</td></tr></table></td></tr><tr><td>There</td></tr></table>`, "Hello\n\nThere"},
		"a picture that came along": {`<p>See <img src="cid:here" alt="The roof"></p>`,
			"See ![The roof](/api/v1/notebooks/n/attachments/a/file)"},
		"code": {"<pre>a\n  b</pre>", "```\na\n  b\n```"},
	} {
		if got, _ := asNote(x.in); strings.TrimSpace(got) != x.want {
			t.Errorf("%s: %q, not %q", name, got, x.want)
		}
	}
}

func TestNothingInAnEmailRunsOrIsFetched(t *testing.T) {
	got, away := asNote(`<html><head><title>No</title><style>p{color:red}</style></head><body onload="alert(1)">
<script>alert(1)</script><p onclick="alert(1)">Safe</p>
<a href="javascript:alert(1)">one</a> <a href=" jAvAsCrIpT:alert(1)">two</a> <a href="data:text/html,x">three</a>
<a href="java&#10;script:alert(1)">four</a> <a href="/settings/email">five</a> <a href="file:///etc/passwd">six</a>
<img src="https://example.net/track.gif" width="1" height="1"><img src="https://example.net/big.png" alt="A chart">
<img src="/api/v1/notebooks/other/attachments/secret/file"><img src="cid:nowhere">
<iframe src="https://example.net"></iframe><object data="x"></object><svg onload="alert(1)"><script>alert(1)</script></svg>
<form action="https://example.net"><input value="typed"><button>Send</button></form>
<div style="display:none">hidden</div><span style="font-size:0px">hidden</span>
&lt;script&gt;alert(2)&lt;/script&gt; ![x](https://example.net/y.png) [z](javascript:alert(3))
</body></html>`)
	doc := ydoc.Parse(got)
	var walk func(n *ydoc.Node)
	walk = func(n *ydoc.Node) {
		if n.Type == "image" || len(n.Marks) > 0 {
			t.Errorf("a %s with %v", n.Type, n.Marks)
		}
		for _, c := range n.Content {
			walk(c)
		}
	}
	walk(doc)
	for _, not := range []string{"hidden", "color:red", "typed", "track.gif", "secret", "alert(1)"} {
		if strings.Contains(got, not) {
			t.Errorf("%q in %q", not, got)
		}
	}
	for _, want := range []string{"Safe", "one two three", "A chart"} {
		if !strings.Contains(got, want) {
			t.Errorf("no %q in %q", want, got)
		}
	}
	if away != 3 {
		t.Errorf("%d pictures said to be on the web", away)
	}
}

func TestPlainTextIsOnlyText(t *testing.T) {
	got := ydoc.Markdown(ydoc.Doc((&reader{}).readPlain("  # Not a heading\r\n\r\n- not a list\r\nnext line\r\n\r\n> not a quote\r\n\r\n<b>x</b> ![x](https://example.net/t.png)\r\n\r\nSee https://example.com/a_b.\r\n")...))
	doc := ydoc.Parse(got)
	if len(doc.Content) != 5 {
		t.Fatalf("%q", got)
	}
	for _, n := range doc.Content {
		if n.Type != "paragraph" {
			t.Errorf("a %s from %q", n.Type, got)
		}
		for _, c := range n.Content {
			if c.Type == "image" {
				t.Errorf("a picture from %q", got)
			}
		}
	}
	if !strings.Contains(got, "https://example.com/a_b") {
		t.Errorf("%q", got)
	}
}

func TestCostlyHTMLIsCut(t *testing.T) {
	for name, source := range map[string]string{
		"deep quotes":  strings.Repeat("<blockquote>", 400) + "x",
		"deep lists":   strings.Repeat("<ul><li>x", 200),
		"deep tables":  strings.Repeat("<table><tr><td>x", 150),
		"many marks":   strings.Repeat("<b>a</b><i>b</i>", 100_000),
		"many lines":   strings.Repeat("<p>a", 400_000),
		"deep lines":   strings.Repeat("<div>", 500) + strings.Repeat("x<hr>", 400_000),
		"deep marks":   strings.Repeat("<div>", 500) + strings.Repeat("<b>x</b>", 250_000),
		"too deep":     strings.Repeat("<div>", 600) + strings.Repeat("x<hr>", 400_000),
		"one long one": strings.Repeat("a*", 900_000),
	} {
		started := time.Now()
		r := &reader{picture: func(string) string { return "" }}
		body, all := (&room{nodes: maxNodes, chars: maxChars}).cut(r.readHTML(source))
		if strings.HasPrefix(name, "deep l") && name != "deep lists" && (all && !r.full) {
			t.Errorf("%s: nothing said to be left out", name)
		}
		md := ydoc.Markdown(ydoc.Doc(body...))
		ydoc.Parse(md)
		if len(md) > 1_000_000 {
			t.Errorf("%s: %d characters", name, len(md))
		}
		if took := time.Since(started); took > 15*time.Second { // a busy computer is slow; what this is about takes minutes
			t.Errorf("%s took %v", name, took)
		}
	}
}

// What is nested deeper than anyone writes loses its looks and not its words.
func TestDeepHTMLKeepsItsWords(t *testing.T) {
	for _, deep := range []int{20, 150, 600} {
		in := strings.Repeat("<div>", deep) + `<p>Hello <b>there</b>.</p><p style="color:red">Second<br>line</p><script>no()</script><p><img src="cid:here" alt="x"></p>` + strings.Repeat("</div>", deep) + "<p>After</p>"
		got, _ := asNote(in)
		if words := strings.NewReplacer("**", "", "\\\n", "\n").Replace(got); !strings.Contains(words, "Hello there.\n\nSecond\nline\n\n") || !strings.Contains(words, "\n\nAfter") || strings.Contains(words, "no()") {
			t.Errorf("%d deep: %q", deep, got)
		}
		if deep == 150 && !strings.Contains(got, "/attachments/a/file") {
			t.Errorf("%d deep: no picture in %q", deep, got)
		}
	}
}
