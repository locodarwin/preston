package main

import (
	"errors"
	"strings"
	"testing"
)

// Names and errors printed in a terminal carry nothing it would obey, and
// lose no words.
func TestPrintedTextLeavesOutEscapes(t *testing.T) {
	bad := "\x1b\u009b\u202e\u200b\a"
	if got := printable("Dana" + bad + "Lee"); strings.ContainsAny(got, bad) || !strings.HasPrefix(got, "Dana") || !strings.HasSuffix(got, "Lee") {
		t.Errorf("printable = %q", got)
	}
	if got := errorLine(errors.New("no user " + bad)); strings.ContainsAny(got, bad) {
		t.Errorf("errorLine = %q", got)
	}
	if got := errorLine(errors.New("usage: a\n  b\tc")); got != "usage: a\n  b\tc" {
		t.Errorf("a usage line = %q", got)
	}
}
