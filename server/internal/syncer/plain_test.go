package syncer_test

import (
	"testing"

	"github.com/locodarwin/preston/server/internal/syncer"
)

func TestARefusalNamesNothingFromInside(t *testing.T) {
	const unread = "The server could not read it. Reload Preston to be sure that you have its newest version."
	for message, want := range map[string]string{
		"note_field has no field \"smell\".":                     unread,
		"title: must be one line":                                unread,
		"\"spaceship\" is not something Preston syncs.":          unread,
		"The row has no valid ID.":                               unread,
		"A word is in one list: give user_id or subnotebook_id.": unread,
		"title: must be at most 200 characters":                  "It is too long, or there is too much of it.",
		"Notes go at most 10 deep.":                              "Notes go at most 10 deep.",
		"A folder cannot go inside itself.":                      "A folder cannot go inside itself.",
	} {
		if got, _ := (syncer.Result{Status: "rejected", Message: message}).ForApp(); got.Message != want {
			t.Errorf("%s: %q, want %q", message, got.Message, want)
		}
	}
	// A name may begin with a small letter.
	for _, code := range []string{syncer.LockedCode, syncer.CheckedOutCode} {
		const message = "jo has this file checked out since 9:00. Ask for it."
		if got, _ := (syncer.Result{Status: "rejected", Code: code, Message: message}).ForApp(); got.Message != message {
			t.Errorf("%s: %q", code, got.Message)
		}
	}
	gone := syncer.Result{Status: "rejected", Code: syncer.NotAllowedCode, Message: "parent_id points at a note that does not exist."}
	if got, _ := gone.ForApp(); got.Message != "Something it belongs to is gone, or is no longer shared with you." {
		t.Errorf("a missing row: %q", got.Message)
	}
	if got, was := (syncer.Result{Status: "applied"}).ForApp(); got.Message != "" || was != "" {
		t.Errorf("an edit that was taken: %v %q", got, was)
	}
}
