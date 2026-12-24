// The note just opened from search, until it has gone to what was found in it. Apart
// from the rest of search, for every note looks here.
class AtMatch {
	note = $state.raw<{ id: string; words: string[] } | null>(null);

	/** `words` are the ones it was found by, folded. */
	set(id: string, words: string[]) {
		this.note = words.length ? { id, words } : null;
	}

	/** Forgets it, once it is shown. */
	done(id: string) {
		if (this.note?.id === id) this.note = null;
	}
}

export const atMatch = new AtMatch();
