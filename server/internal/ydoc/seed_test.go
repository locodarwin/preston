package ydoc

import "testing"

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
