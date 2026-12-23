package syncer_test

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/locodarwin/preston/server/internal/syncer"
)

// The server counts the words of a text as the app does.
func TestCountWords(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/word-vectors.json")
	must(t, err)
	var vectors []struct {
		Text  string
		Words int
	}
	must(t, json.Unmarshal(raw, &vectors))
	if len(vectors) < 15 {
		t.Fatalf("only %d texts to count", len(vectors))
	}
	for _, v := range vectors {
		if got := syncer.CountWords(v.Text); got != v.Words {
			t.Errorf("%q has %d words, want %d", v.Text, got, v.Words)
		}
	}
}
