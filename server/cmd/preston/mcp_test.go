package main

import (
	"cmp"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/locodarwin/preston/server/internal/backup"
)

// An agent works in a folder of the desktop app's with no Preston running, lets go of it
// soon after, and goes through the app's own while that is open.
func TestAgentInAFolder(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, "data")
	k := newKillable(t, dir)
	if err := cmp.Or(k.start(), k.enter()); err != nil {
		t.Fatal(err)
	}
	var made struct{ Secret string }
	if _, raw, err := k.call(k.client, "POST", "/me/tokens", "application/json", strings.NewReader(`{"name":"Agent","canWrite":true, "allNotebooks": true}`), &made); err != nil || made.Secret == "" {
		t.Fatalf("a token: %s %v", raw, err)
	}
	k.kill()

	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "mcp", "--data-dir", home)
	cmd.Env = append(os.Environ(), commandKey+"=1", "PRESTON_TOKEN="+made.Secret)
	cmd.Stderr = os.Stderr
	s, err := mcp.NewClient(&mcp.Implementation{Name: "test"}, nil).Connect(ctx, &mcp.CommandTransport{Command: cmd}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	call := func(name string, args map[string]any) string {
		t.Helper()
		r, err := s.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		said := r.Content[0].(*mcp.TextContent).Text
		if r.IsError {
			t.Fatalf("%s: %s", name, said)
		}
		return said
	}
	call("create_note", map[string]any{"title": "Made while closed"})
	if _, err := backup.Lock(dir); !errors.Is(err, backup.ErrLocked) {
		t.Error("nothing holds the folder just after")
	}
	// The app opens: it waits for the folder, and the agent goes through it.
	if err := k.start(); err != nil {
		t.Fatal(err)
	}
	if said := call("find_notes", nil); !strings.Contains(said, "Made while closed") {
		t.Errorf("found: %s", said)
	}
	if at, err := os.ReadFile(filepath.Join(dir, addressFile)); err != nil || !strings.Contains(string(at), k.addr) {
		t.Errorf("the address = %q %v", at, err)
	}
	if err := mcpServe([]string{"--data-dir", t.TempDir()}, strings.NewReader(""), os.Stdout); err == nil {
		t.Error("a folder with no notes is taken")
	}
}
