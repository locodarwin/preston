package notename

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// The web app names notes by the same cases.
func TestSharedVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/name-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Names []struct{ Title, Body, Name string }
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Names) < 40 {
		t.Fatalf("only %d cases", len(v.Names))
	}
	for _, c := range v.Names {
		if got := Of(c.Title, c.Body); got != c.Name {
			t.Errorf("Of(%q, %q) = %q, want %q", c.Title, c.Body, got, c.Name)
		}
	}
}

func TestShown(t *testing.T) {
	if got := Shown("", "\n&nbsp;\n"); got != Untitled {
		t.Errorf("an empty note is shown as %q", got)
	}
	if got := Shown("", "Milk"); got != "Milk" {
		t.Errorf("a note with words is shown as %q", got)
	}
}

// A name is worked out for every row of a list, so text made to be slow must
// not be.
func TestHardTextIsQuick(t *testing.T) {
	start := time.Now()
	for _, bit := range []string{"[", "![", "> ", "- ", "`", "<", "&", "[a](", "\\", "**", "| "} {
		name := Of("", strings.Repeat(bit, 1_000_000/len(bit)))
		if n := utf8.RuneCountInString(name); n > maxName {
			t.Errorf("a name of %d characters from %q", n, bit)
		}
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("took %s", took)
	}
}
