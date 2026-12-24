package find

import (
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

type vectors struct {
	Parse  [][2]json.RawMessage
	Read   [][2]json.RawMessage
	Fold   [][2]string
	Differ [][2]string
	Search struct {
		Me, Zone       string
		Places, People []Named
		Notes          []Note
		Finds          [][2]json.RawMessage
	}
}

// both reads a case: what is typed, and what is to come of it.
func both[T any](t *testing.T, c [2]json.RawMessage) (typed string, want T) {
	t.Helper()
	if err := json.Unmarshal(c[0], &typed); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(c[1], &want); err != nil {
		t.Fatal(err)
	}
	return typed, want
}

// The app reads, folds, matches and orders by the same cases.
func TestSharedVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/search-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Parse) < 40 || len(v.Fold) < 25 || len(v.Search.Finds) < 50 {
		t.Fatalf("only %d, %d and %d cases", len(v.Parse), len(v.Fold), len(v.Search.Finds))
	}
	for _, c := range v.Parse {
		typed, want := both[[]Term](t, c)
		if got := Parse(typed); !slices.Equal(got, want) {
			t.Errorf("Parse(%q) = %+v, want %+v", typed, got, want)
		}
	}
	if len(v.Read) < 10 {
		t.Fatalf("only %d texts", len(v.Read))
	}
	for _, c := range v.Read {
		body, want := both[[]string](t, c)
		if got := textLines(body); !slices.Equal(got, want) {
			t.Errorf("%q reads %q, want %q", body, got, want)
		}
	}
	for _, c := range v.Fold {
		if got := Fold(c[0]); got != c[1] {
			t.Errorf("Fold(%q) = %+q, want %+q", c[0], got, c[1])
		}
	}
	for _, c := range v.Differ {
		if Fold(c[0]) == Fold(c[1]) {
			t.Errorf("%q and %q fold to the same", c[0], c[1])
		}
	}
	zone, err := time.LoadLocation(v.Search.Zone)
	if err != nil {
		t.Fatal(err)
	}
	around := Around{Places: v.Search.Places, People: v.Search.People, Me: v.Search.Me, Zone: zone}
	for _, c := range v.Search.Finds {
		typed, want := both[[]string](t, c)
		s := New(Parse(typed), around)
		var found []Found
		for _, n := range v.Search.Notes {
			if f, ok := s.Match(n); ok {
				found = append(found, f)
			}
		}
		InOrder(found)
		got := make([]string, len(found))
		for i, f := range found {
			got[i] = f.ID
		}
		if !slices.Equal(got, want) {
			t.Errorf("%q finds %v, want %v", typed, got, want)
		}
	}
}

// Text made to be slow is not.
func TestHardTextIsQuick(t *testing.T) {
	start := time.Now()
	s := New(Parse("roof"), Around{})
	for _, bit := range []string{"[", "![", "> ", "- ", "`", "` `` ", "<", "<!--", "&", "[a](", "\\", "**", "| ", " ", "# ", " #", "é", "ro"} {
		s.Match(Note{ID: "a", Body: strings.Repeat(bit, 1_000_000/len(bit))})
		Parse(strings.Repeat(bit, MaxQuery))
	}
	if d := time.Since(start); d > 10*time.Second {
		t.Errorf("it took %v", d)
	}
}

func BenchmarkMatch(b *testing.B) {
	n := Note{ID: "a", Title: "A note", Body: strings.Repeat("The rain does not **stop**, and nobody says why. ", 250)}
	s := New(Parse("roof"), Around{})
	for b.Loop() {
		s.Match(n)
	}
}
