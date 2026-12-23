package httpapi

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/locodarwin/preston/server/internal/syncer"
)

// A device whose clock is ahead is not refused edit by edit, which would cost it all
// that was written there: it learns the server's time and sends the edits again.
func TestAPushFromADeviceWithAWrongClock(t *testing.T) {
	s := newAuthServer(t)
	b := s.browser(t)
	s.setup(t, b)
	_, list := b.doList("GET", "/notebooks")
	path := "/notebooks/" + list[0]["id"].(string) + "/sync/push"
	at := func(d time.Duration) string {
		return fmt.Sprintf("%013d-0000-phone", time.Now().Add(d).UnixMilli())
	}
	edit := func(hlc string, fields map[string]any) map[string]any {
		return map[string]any{"opId": uuid.NewString(), "entity": "subnotebook", "id": uuid.NewString(), "hlc": hlc, "fields": fields}
	}
	push := func(ops ...any) map[string]any { return map[string]any{"schema": syncer.Schema, "ops": ops} }
	good := map[string]any{"name": "Shed", "sort_key": "a0"}

	resp, body := b.do("POST", path, push(edit(at(0), good), edit(at(2*time.Minute), good)))
	if resp.StatusCode != 409 || body["error"] != syncer.ClockAheadCode {
		t.Fatalf("push from the future = %d %v, want 409 %s", resp.StatusCode, body, syncer.ClockAheadCode)
	}
	ms, err := strconv.ParseInt(resp.Header.Get(TimeHeader), 10, 64)
	if err != nil || math.Abs(float64(time.Now().UnixMilli()-ms)) > 5000 {
		t.Fatalf("%s = %q, want the time now", TimeHeader, resp.Header.Get(TimeHeader))
	}
	// None of it was taken, and a clock a little ahead is no matter.
	resp, body = b.do("POST", path, push(edit(at(30*time.Second), good)))
	if resp.StatusCode != 200 || body["seq"] != float64(1) {
		t.Fatalf("push = %d %v, want the first change", resp.StatusCode, body)
	}

	// What is wrong with an edit is told to the person in words of their own.
	for name, fields := range map[string]map[string]any{
		"a field's name": {"name": "Shed", "sort_key": "a0", "smell": "tar"},
		"a wrong kind":   {"name": 7, "sort_key": "a0"},
		"too long":       {"name": strings.Repeat("x", 5000), "sort_key": "a0"},
	} {
		_, body = b.do("POST", path, push(edit(at(0), fields)))
		res := body["results"].([]any)[0].(map[string]any)
		message, _ := res["message"].(string)
		if res["status"] != "rejected" || message == "" || strings.ContainsAny(message, "_:\"") || strings.Contains(message, "name") {
			t.Errorf("%s: %v", name, res)
		}
	}
}
