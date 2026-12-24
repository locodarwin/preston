// Package places says what of a notebook a token or a bot can be given.
package places

import "slices"

// The kinds of place. What kind a place is stands apart from which subnotebook it is, so
// that no ID can be taken for a kind.
const (
	// Unfiled is the person's own Unfiled.
	Unfiled = "unfiled"
	// Shared is what belongs to the notebook itself: its templates and Notebook Files.
	Shared = "shared"
	// All is the whole notebook, with the subnotebooks it gets later.
	All = "all"
	// Subnotebook is one of them, named by its ID.
	Subnotebook = "subnotebook"
)

// Place is a part of a notebook. Subnotebook is an ID when Kind is that, and else empty.
type Place struct{ Kind, Subnotebook string }

// Is says whether a word is a kind of place, which no row may have as its ID.
func Is(word string) bool {
	return slices.Contains([]string{Unfiled, Shared, All, Subnotebook}, word)
}
