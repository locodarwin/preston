package syncer

import (
	"github.com/locodarwin/preston/server/internal/apperr"
	"github.com/locodarwin/preston/server/internal/ids"
	"github.com/locodarwin/preston/server/internal/syncer/places"
)

// Rows whose ID is worked out from what they are, so that two devices making
// the same one offline make one row: a file a note links to, a template's field on a
// note, a word in a list. web/src/lib/sync/entities.ts works them
// out the same way, and shared/id-vectors.json holds both to it.

// workedID says how an entity's IDs are worked out.
type workedID struct {
	// from says, for people, what the ID is made from.
	from string
	// of is the ID for a new row's values, or "" when the row is one whose
	// ID is drawn (a field of a note's own) or lacks what the ID is made
	// from.
	of func(notebookID string, value func(name string) string) string
	// mayBeDrawn says some of the entity's rows have an ID that is drawn.
	mayBeDrawn bool
}

var workedIDs = map[string]workedID{
	"note": {from: "the notebook, created_by and day, for a daily note", mayBeDrawn: true, of: func(notebookID string, v func(string) string) string {
		if v("day") == "" {
			return ""
		}
		return DayNoteID(notebookID, v("created_by"), v("day"), 1)
	}},
	"note_file": {from: "note_id and file_id", of: func(_ string, v func(string) string) string {
		return ids.Pair(v("note_id"), v("file_id"))
	}},
	"note_field": {from: "note_id and field_id, for a template's field", mayBeDrawn: true, of: func(_ string, v func(string) string) string {
		return NoteFieldID(v("note_id"), v("field_id"))
	}},
	"dictionary_word": {from: "the notebook, the list (user_id, subnotebook_id, or neither for the notebook's own) and the word", of: func(notebookID string, v func(string) string) string {
		return WordID(notebookID, v("user_id")+v("subnotebook_id"), v("word"))
	}},
	"favorite": {from: "the notebook, user_id, and note_id or subnotebook_id", of: func(notebookID string, v func(string) string) string {
		return FavoriteID(notebookID, v("user_id"), v("note_id")+v("subnotebook_id"))
	}},
}

// PairID is the ID of a row that stands for a pair (a file a note links
// to): a hash of the two IDs in order (ids.Pair), so the same pair always
// makes the same row and nobody can choose two IDs of their own that make
// another's. It is "" when either is empty.
func PairID(a, b string) string { return ids.Pair(a, b) }

// NoteFieldID is the ID of a note's row for a template's field.
func NoteFieldID(noteID, fieldID string) string { return ids.Pair(noteID, fieldID) }

// WordID is the ID of a word in a list: a person's (their user ID), a
// subnotebook's, or the notebook's own (""), whose list goes by the notebook's ID.
// Words are compared exactly, so "Mara" and "mara" are two. The notebook is
// part of it, since a person has a list in each.
func WordID(notebookID, list, word string) string {
	if word == "" {
		return ""
	}
	if list == "" {
		list = notebookID
	}
	return ids.HashID("word\n" + notebookID + "\n" + list + "\n" + word)
}

// FavoriteID is the ID of someone's favorite: a note or a subnotebook of a notebook.
func FavoriteID(notebookID, userID, of string) string {
	if userID == "" || of == "" {
		return ""
	}
	return ids.HashID("favorite\n" + notebookID + "\n" + userID + "\n" + of)
}

// workedIDOf is the ID a row's values make, or "" when they make none.
func workedIDOf(e *entity, notebookID string, values map[string]any) string {
	w, ok := workedIDs[e.name]
	if !ok {
		return ""
	}
	return w.of(notebookID, func(name string) string {
		s, _ := values[name].(string)
		return s
	})
}

// checkNewID holds a new row to its ID. One whose ID is worked out has the
// one Preston works out, so that a row given another cannot stand in for it
// and block the real one. And IDs are one space for every notebook, so a row
// given by its device or script (chosen) an ID of the shape Preston works IDs
// out in must be the row it was worked out for: anywhere else it would stand
// for good in that row's way. Any other ID is anyone's.
func checkNewID(e *entity, r *row, notebookID, userID string, chosen bool) error {
	if places.Is(r.id) {
		// Preston calls places by these words, and a row that goes by one only confuses.
		return refuse(apperr.Invalid, "id", "%q is a word Preston uses itself. Choose another ID, or leave it out.", r.id)
	}
	own := workedIDOf(e, notebookID, r.values)
	day, _ := r.values["day"].(string)
	switch {
	case e.name == "note" && isDayNote(r.id, notebookID, userID, day), e.name == "subnotebook" && isDaily(r.id, notebookID, userID):
		return nil
	}
	switch {
	case own != "" && own != r.id:
		return refuse(apperr.Invalid, "id", "A %s's ID is made from %s.", e.label(), workedIDs[e.name].from)
	case own == "" && chosen && ids.IsHashed(r.id):
		return refuse(apperr.Invalid, "id", "That ID is one Preston works out for something else. Choose another, or leave it out.")
	}
	return nil
}

// wordLists are the fields that name the list a word is in; with neither it is
// in the notebook's.
var wordLists = []string{"user_id", "subnotebook_id"}

// checkOneList holds a new word to at most one of the lists it can name: a
// person's or a subnotebook's, and with neither it is in the notebook's. A new favorite is
// one thing.
func checkOneList(e *entity, r *row) error {
	if e.name == "favorite" && (r.values["note_id"] == nil) == (r.values["subnotebook_id"] == nil) {
		return refuse(apperr.Invalid, "note_id", "A favorite is a note or a subnotebook: give note_id or subnotebook_id.")
	}
	if e.name != "dictionary_word" || r.values["user_id"] == nil || r.values["subnotebook_id"] == nil {
		return nil
	}
	return refuse(apperr.Invalid, "subnotebook_id", "A word is in one list: give user_id or subnotebook_id, or neither for the notebook's.")
}
