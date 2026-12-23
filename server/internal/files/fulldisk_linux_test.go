package files

import (
	"bytes"
	"errors"
	"os"
	"testing"

	"github.com/locodarwin/preston/server/internal/dbtest"
)

// A disk that fills up in the middle of a file, whatever its free space said
// before, refuses the file as one with no room and keeps nothing of it.
func TestAFileThatDoesNotFitLeavesNothing(t *testing.T) {
	dbtest.OnSmallDisk(t, 4, func(t *testing.T, dir string) {
		s, err := New(dir + "/files")
		if err != nil {
			t.Fatal(err)
		}
		s.SetFree(func() (uint64, error) { return 1 << 40, nil })
		if _, _, _, err := s.Save(bytes.NewReader(make([]byte, 5<<20)), 25<<20); !errors.Is(err, ErrNoRoom) {
			t.Errorf("a file past the disk's room: %v", err)
		}
		if left, _ := os.ReadDir(dir + "/files"); len(left) != 0 {
			t.Errorf("left behind: %v", left)
		}
		if _, _, _, err := s.Save(bytes.NewReader(make([]byte, 1<<20)), 25<<20); err != nil {
			t.Errorf("a file that fits: %v", err)
		}
	})
}
