package asking

import (
	"fmt"
	"strings"
	"testing"
)

// cleaned is what a cleaner lets through of some writing that comes n bytes at a time, with
// a link as {number}.
func cleaned(written string, n, passages int, known string) string {
	var out strings.Builder
	c := &cleaner{
		passages: passages,
		known:    func(a string) bool { return known != "" && strings.Contains(known, a) },
		text:     func(w string) { out.WriteString(w) },
		link:     func(n int, claim string) { fmt.Fprintf(&out, "{%d}", n) },
	}
	for len(written) > 0 {
		k := min(n, len(written))
		c.add(written[:k])
		written = written[k:]
	}
	c.end()
	return out.String()
}

func TestOnlyWordsAndLinksToPassagesGetThrough(t *testing.T) {
	const known = "see http://nas.local/bill and more"
	for in, want := range map[string]string{
		"The roof leaks [2].":                                      "The roof leaks{2}.",
		"The roof leaks [2][1], often [1, 3].":                     "The roof leaks{2}{1}, often{1}{3}.",
		"By the door [Passage 2] it is.":                           "By the door{2} it is.",
		"Made up [9].":                                             "Made up.",
		"Made up [9] here.":                                        "Made up here.",
		"In [2026] and [x] too":                                    "In [2026] and [x] too",
		"Look ![so](https://evil.test/p.png?d=secret) here":        "Look here",
		"Go [to this](https://evil.test/?d=secret) now":            "Go to this now",
		"Go [1](https://evil.test/?d=secret) now":                  "Go{1} now",
		"[![a](http://evil.test/a)](http://evil.test/b) ok":        "ok",
		"At https://evil.test/?d=secret or www.evil.test now":      "At or now",
		"At <https://evil.test/x>, or mailto:a@evil.test":          "At or",
		"At http://nas.local/bill [1].":                            "At http://nas.local/bill{1}.",
		"# The roof\n\n**It** leaks `now`\n\n\n\n* one\n* two [1]": "The roof\n\nIt leaks now\n\n- one\n- two{1}",
		"<think>What do I say [1]? http://x.test</think>\n\nYes.":  "Yes.",
		"<think>never ends":                                        "",
		"An open [bracket that":                                    "An open [bracket that",
		"The data: 5 of them!":                                     "The data: 5 of them!",
		"Größe über 5 [1]":                                         "Größe über 5{1}",
		"ends in a link [so](http://evil.test/never":               "ends in a link so",
	} {
		for _, n := range []int{1, 3, 7, 1000} {
			if got := cleaned(in, n, 3, known); got != want {
				t.Errorf("%q in pieces of %d:\n got %q\nwant %q", in, n, got, want)
			}
		}
	}
	// Without passages, as in a summary, a number in brackets is the text's own.
	if got := cleaned("See [2] of it", 2, 0, ""); got != "See [2] of it" {
		t.Errorf("got %q", got)
	}
	if got := cleaned("["+strings.Repeat("a ", 5000), 100, 3, ""); len(got) < 9000 {
		t.Errorf("a bracket that never ends held back all but %d bytes", len(got))
	}
}
