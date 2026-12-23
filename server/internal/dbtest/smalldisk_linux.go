package dbtest

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

const (
	smallDiskKey = "PRESTON_TEST_SMALL_DISK"
	// readyDiskKey names a small disk that is there already, where the tests
	// may not mount one: the CI runner's (deploy/runner/slot.sh).
	readyDiskKey = "PRESTON_TEST_SMALL_DISK_AT"
	// requireDiskKey, set to 1, makes a test that finds no small disk fail
	// instead of being skipped.
	requireDiskKey = "PRESTON_TEST_REQUIRE_SMALL_DISK"
)

// readyDiskMost is the largest disk taken for a small one: a folder of the
// computer's own disk, named by mistake, must not be filled up.
const readyDiskMost = 256 << 20

// OnSmallDisk runs fn with a directory on a disk of its own of that many
// megabytes, which really fills up. The test runs itself again in a
// namespace where it may mount one, seen by nobody else and gone with it, or
// takes the one PRESTON_TEST_SMALL_DISK_AT names. It is skipped where there is
// neither, unless PRESTON_TEST_REQUIRE_SMALL_DISK is 1.
func OnSmallDisk(t *testing.T, megabytes int, fn func(t *testing.T, dir string)) {
	t.Helper()
	if at := os.Getenv(readyDiskKey); at != "" {
		onReadyDisk(t, at, int64(megabytes)<<20, fn)
		return
	}
	if dir := os.Getenv(smallDiskKey); dir != "" {
		if err := syscall.Mount("tmpfs", dir, "tmpfs", 0, "size="+strconv.Itoa(megabytes)+"m"); err != nil {
			noSmallDisk(t, "no small disk can be mounted here: %v", err)
		}
		fn(t, dir)
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=^"+t.Name()+"$", "-test.v")
	cmd.Env = append(os.Environ(), smallDiskKey+"="+t.TempDir())
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Cloneflags:  syscall.CLONE_NEWUSER | syscall.CLONE_NEWNS,
		UidMappings: []syscall.SysProcIDMap{{HostID: os.Getuid(), Size: 1}},
		GidMappings: []syscall.SysProcIDMap{{HostID: os.Getgid(), Size: 1}},
	}
	out, err := cmd.CombinedOutput()
	switch {
	case err != nil && len(out) == 0:
		noSmallDisk(t, "no namespace of its own here: %v", err)
	case err != nil:
		t.Fatalf("on a small disk: %v\n%s", err, out)
	case strings.Contains(string(out), "--- SKIP"):
		t.Skipf("%s", out)
	}
	t.Logf("%s", out)
}

func noSmallDisk(t *testing.T, format string, args ...any) {
	t.Helper()
	if os.Getenv(requireDiskKey) == "1" {
		t.Fatalf(format, args...)
	}
	t.Skipf(format, args...)
}

// onReadyDisk runs fn on the disk mounted at at, one test at a time, those of
// other packages too, each in an empty folder and with as much room as it
// asked for: a file beside the folder takes up the rest. A ready disk that
// won't do is a mistake in how the tests are run, so it fails them.
func onReadyDisk(t *testing.T, at string, size int64, fn func(t *testing.T, dir string)) {
	t.Helper()
	lock, err := os.OpenFile(filepath.Join(at, "lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		t.Fatalf("the small disk at %s: %v", at, err)
	}
	// Closing it, or the test's end however it comes, lets the next one in.
	defer func() { _ = lock.Close() }()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatalf("the small disk at %s: %v", at, err)
	}
	dir, rest := filepath.Join(at, "test"), filepath.Join(at, "rest")
	// Only what is this function's own is removed.
	clean := func() {
		if err := errors.Join(os.RemoveAll(dir), os.RemoveAll(rest)); err != nil {
			t.Errorf("emptying the small disk at %s: %v", at, err)
		}
	}
	clean() // a test that was killed left its files
	defer clean()
	var disk syscall.Statfs_t
	if err := syscall.Statfs(at, &disk); err != nil {
		t.Fatalf("the small disk at %s: %v", at, err)
	}
	total, free := int64(disk.Blocks)*disk.Bsize, int64(disk.Bavail)*disk.Bsize
	if total > readyDiskMost {
		t.Fatalf("%s is on a disk of %d MB, not on a small one", at, total>>20)
	}
	if free < size {
		t.Fatalf("the small disk at %s has %d MB free, and this test needs %d", at, free>>20, size>>20)
	}
	if err := os.WriteFile(rest, make([]byte, free-size), 0o600); err != nil {
		t.Fatalf("the small disk at %s: %v", at, err)
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatalf("the small disk at %s: %v", at, err)
	}
	fn(t, dir)
}

// Fill takes all the room left on the disk dir is on but for spare bytes,
// and returns what gives it back.
func Fill(t *testing.T, dir string, spare int64) (empty func()) {
	t.Helper()
	f, err := os.CreateTemp(dir, "ballast-*")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	block := make([]byte, 4096)
	var size int64
	for {
		n, err := f.Write(block)
		size += int64(n)
		if err != nil {
			break
		}
	}
	if err := f.Truncate(max(0, size-spare)); err != nil {
		t.Fatal(err)
	}
	return func() { _ = os.Remove(f.Name()) }
}
