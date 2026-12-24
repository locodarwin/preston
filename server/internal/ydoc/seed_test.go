package ydoc

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"testing"
)

// A template's text put in a daily note is told from what anyone typed by its client,
// and only when there is nothing else in the update.
func TestIsSeed(t *testing.T) {
	text := func(client uint64, md string, base ...[]byte) []byte {
		t.Helper()
		update, err := Replace(base, Parse(md), client)
		if err != nil {
			t.Fatal(err)
		}
		return update
	}
	seed := text(SeedClients+5, "## Done\n\n- one")
	typed := text(77, "## Done")
	both, err := Merge(seed, typed)
	if err != nil {
		t.Fatal(err)
	}
	for what, c := range map[string]struct {
		update []byte
		want   bool
	}{
		"a template's text":            {seed, true},
		"the last client of a window":  {text(SeedClients-1, "x"), false},
		"typing":                       {typed, false},
		"both in one":                  {both, false},
		"part of it taken out":         {text(SeedClients+6, "## Done", seed), false},
		"nothing":                      {nil, false},
		"an update with nothing in it": {[]byte{0, 0}, false},
		"one cut short":                {seed[:len(seed)-3], false},
		"one that says it is endless":  {[]byte{0xff, 0xff, 0xff, 0xff, 0x7f}, false},
	} {
		if got := IsSeed(c.update); got != c.want {
			t.Errorf("%s: %v", what, got)
		}
	}
}

// The app's own, which the server has to tell and to read (shared/seed-vectors.json).
func TestTheAppsSeeds(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/seed-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Seeds []struct{ Markdown, Update string }
	}
	if err := json.Unmarshal(raw, &vectors); err != nil || len(vectors.Seeds) == 0 {
		t.Fatalf("%d seeds, %v", len(vectors.Seeds), err)
	}
	for _, s := range vectors.Seeds {
		update, err := base64.StdEncoding.DecodeString(s.Update)
		if err != nil {
			t.Fatal(err)
		}
		if !IsSeed(update) {
			t.Errorf("not told as one: %q", s.Markdown)
		}
		doc, err := Read(update, update)
		if err != nil {
			t.Fatal(err)
		}
		if got, want := Markdown(doc), Markdown(Parse(s.Markdown)); got != want {
			t.Errorf("%q reads %q", want, got)
		}
	}
}
