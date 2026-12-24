// Package places names the parts of a notebook that a token or a bot can be given, apart
// from its subnotebooks, which go by their IDs.
package places

const (
	// Unfiled is the person's own Unfiled.
	Unfiled = "unfiled"
	// Shared is what belongs to the notebook itself: its templates and Notebook Files.
	Shared = "shared"
	// All is the whole notebook, with the subnotebooks it gets later.
	All = "all"
)
