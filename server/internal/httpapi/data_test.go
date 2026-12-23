package httpapi

import (
	"strings"
	"testing"

	"github.com/google/uuid"
)

// Deleting an account takes the person out and leaves what they wrote,
// credited to nobody by name.
func TestDeletingAnAccountOverHTTP(t *testing.T) {
	s := newAuthServer(t)
	owner := s.browser(t)
	s.setup(t, owner)
	_, ws := owner.do("POST", "/libraries", map[string]string{"name": "Team"})
	team := ws["id"].(string)
	dana := s.join(t, owner, team, "dana@example.com", "Dana", "member")
	danaID := dana.userID()
	page := owner.biblePage(team, "", "Plan the trip")
	thread, comment := uuid.NewString(), uuid.NewString()
	dana.push(team,
		op("d", "page_thread", thread, map[string]any{"page_id": page, "created_by": danaID, "quote": ""}),
		op("d", "page_comment", comment, map[string]any{"page_id": page, "thread_id": thread, "author_id": danaID, "body": "Booked"}))

	if resp, body := dana.do("POST", "/me/delete", map[string]string{"email": "nope@example.com"}); resp.StatusCode != 400 || body["message"] == "" {
		t.Fatalf("a wrong address = %d %v", resp.StatusCode, body)
	}
	resp, _ := dana.do("POST", "/me/delete", map[string]string{"email": "dana@example.com"})
	if resp.StatusCode != 204 || !strings.Contains(resp.Header.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("delete = %d %v", resp.StatusCode, resp.Header)
	}
	if resp, _ := dana.do("GET", "/me", nil); resp.StatusCode != 401 {
		t.Fatalf("after deletion /me = %d", resp.StatusCode)
	}
	_, former := owner.doList("GET", "/libraries/"+team+"/former-members")
	if len(former) != 1 || former[0]["userId"] != danaID || former[0]["name"] != "Deleted user" || former[0]["deleted"] != true {
		t.Fatalf("former members = %v", former)
	}
	_, snap := owner.do("GET", "/libraries/"+team+"/sync/bootstrap?"+syncQ, nil)
	kept := false
	for _, row := range snap["rows"].([]any) {
		if m := row.(map[string]any); m["id"] == comment {
			kept = true
		}
	}
	if !kept {
		t.Fatal("Dana's comment went with her account")
	}
	// The only admin cannot delete theirs.
	if resp, body := owner.do("POST", "/me/delete", map[string]string{"email": "shawn@example.com"}); resp.StatusCode != 409 {
		t.Fatalf("the only admin = %d %v", resp.StatusCode, body)
	}
}
