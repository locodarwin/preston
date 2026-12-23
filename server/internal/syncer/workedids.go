package syncer

import (
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/ids"
)

// Rows whose ID is worked out from what they are, so that two devices making
// the same one offline make one row: a file a page links to, a template's field on a
// page, a word in a list. web/src/lib/sync/entities.ts works them
// out the same way, and shared/id-vectors.json holds both to it.

// workedID says how an entity's IDs are worked out.
type workedID struct {
	// from says, for people, what the ID is made from.
	from string
	// of is the ID for a new row's values, or "" when the row is one whose
	// ID is drawn (a field of a page's own) or lacks what the ID is made
	// from.
	of func(libraryID string, value func(name string) string) string
	// mayBeDrawn says some of the entity's rows have an ID that is drawn.
	mayBeDrawn bool
}

var workedIDs = map[string]workedID{
	"page_file": {from: "page_id and file_id", of: func(_ string, v func(string) string) string {
		return ids.Pair(v("page_id"), v("file_id"))
	}},
	"page_field": {from: "page_id and field_id, for a template's field", mayBeDrawn: true, of: func(_ string, v func(string) string) string {
		return PageFieldID(v("page_id"), v("field_id"))
	}},
	"dictionary_word": {from: "the library, the list (user_id, project_id, or neither for the library's own) and the word", of: func(libraryID string, v func(string) string) string {
		return WordID(libraryID, v("user_id")+v("project_id"), v("word"))
	}},
}

// PairID is the ID of a row that stands for a pair (a file a page links
// to): a hash of the two IDs in order (ids.Pair), so the same pair always
// makes the same row and nobody can choose two IDs of their own that make
// another's. It is "" when either is empty.
func PairID(a, b string) string { return ids.Pair(a, b) }

// PageFieldID is the ID of a page's row for a template's field.
func PageFieldID(pageID, fieldID string) string { return ids.Pair(pageID, fieldID) }

// WordID is the ID of a word in a list: a person's (their user ID), a
// project's, or the library's own (""), whose list goes by the library's ID.
// Words are compared exactly, so "Mara" and "mara" are two. The library is
// part of it, since a person has a list in each.
func WordID(libraryID, list, word string) string {
	if word == "" {
		return ""
	}
	if list == "" {
		list = libraryID
	}
	return ids.HashID("word\n" + libraryID + "\n" + list + "\n" + word)
}

// workedIDOf is the ID a row's values make, or "" when they make none.
func workedIDOf(e *entity, libraryID string, values map[string]any) string {
	w, ok := workedIDs[e.name]
	if !ok {
		return ""
	}
	return w.of(libraryID, func(name string) string {
		s, _ := values[name].(string)
		return s
	})
}

// checkNewID holds a new row to its ID. One whose ID is worked out has the
// one Preston works out, so that a row given another cannot stand in for it
// and block the real one. And IDs are one space for every library, so a row
// given by its device or script (chosen) an ID of the shape Preston works IDs
// out in must be the row it was worked out for: anywhere else it would stand
// for good in that row's way. Any other ID is anyone's.
func checkNewID(e *entity, r *row, libraryID string, chosen bool) error {
	own := workedIDOf(e, libraryID, r.values)
	switch {
	case own != "" && own != r.id:
		return refuse(apperr.Invalid, "id", "A %s's ID is made from %s.", e.label(), workedIDs[e.name].from)
	case own == "" && chosen && ids.IsHashed(r.id):
		return refuse(apperr.Invalid, "id", "That ID is one Preston works out for something else. Choose another, or leave it out.")
	}
	return nil
}

// wordLists are the fields that name the list a word is in; with neither it is
// in the library's.
var wordLists = []string{"user_id", "project_id"}

// checkOneList holds a new word to at most one of the lists it can name: a
// person's or a project's, and with neither it is in the library's.
func checkOneList(e *entity, r *row) error {
	if e.name != "dictionary_word" || r.values["user_id"] == nil || r.values["project_id"] == nil {
		return nil
	}
	return refuse(apperr.Invalid, "project_id", "A word is in one list: give user_id or project_id, or neither for the library's.")
}
