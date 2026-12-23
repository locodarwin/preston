package ids_test

import (
	"testing"

	"github.com/locodarwin/preston/server/internal/ids"
)

func TestWorkedOutIDs(t *testing.T) {
	note, file := "0190a4c2-6f1e-7b3a-9c4d-2e5f6a7b8c9d", "4f8e2a1c-3b5d-4e6f-8a9b-0c1d2e3f4a5b"
	if got, want := ids.Pair(note, file), "5ed720da-10d3-843a-a10e-001833259355"; got != want {
		t.Errorf("Pair = %s, want %s", got, want)
	}
	if ids.Pair(note, file) == ids.Pair(file, note) {
		t.Error("a pair's ID does not depend on its order")
	}
	for id, want := range map[string]bool{
		note: false, file: false,
		ids.Pair(note, file):                   true,
		"5ED720DA-10D3-843A-A10E-001833259355": false,
		"5ed720da10d3843aa10e001833259355":     false,
		"5ed720da-10d3-843a-010e-001833259355": false, // another variant
		"t1":                                   false,
	} {
		if got := ids.IsHashed(id); got != want {
			t.Errorf("IsHashed(%s) = %t, want %t", id, got, want)
		}
	}
}
