package ydoc

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// What an undo sends has to come to the same text here as on every device,
// in whichever order each had the changes. web/src/lib/docs/undo.ts says what
// was wrong with Yjs's own, and its spec writes shared/undo-vectors.json.
func TestUndoVectors(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "../../../shared/undo-vectors.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name   string     `json:"name"`
		Text   string     `json:"text"`
		Orders [][]string `json:"orders"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range cases {
		for i, order := range c.Orders {
			updates := make([][]byte, len(order))
			for j, u := range order {
				if updates[j], err = base64.StdEncoding.DecodeString(u); err != nil {
					t.Fatal(err)
				}
			}
			want := Canonical(Doc(&Node{Type: "paragraph", Content: []*Node{{Type: "text", Text: c.Text}}}))
			check := func(how string, updates ...[]byte) {
				t.Helper()
				got, err := Read(updates...)
				if err != nil {
					t.Fatalf("%s, device %d, %s: %v", c.Name, i, how, err)
				}
				if Canonical(got) != want {
					t.Errorf("%s, device %d, %s:\n got %s\nwant %s", c.Name, i, how, Canonical(got), want)
				}
			}
			check("as they came", updates...)
			merged, err := Merge(updates...)
			if err != nil {
				t.Fatal(err)
			}
			check("merged", merged)
			compact, err := Compact(updates...)
			if err != nil {
				t.Fatal(err)
			}
			check("compacted", compact)
		}
	}
}
