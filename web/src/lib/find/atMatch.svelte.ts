// The note just opened from search, until it has gone to what was found in it. Apart
// from the rest of search, for every note looks here.
import type { ShownPlace } from './unlinked';

class AtMatch {
	note = $state.raw<{ id: string; words: string[]; place?: ShownPlace } | null>(null);

	/** `words` are the ones it was found by, folded, and `place` the one place where it is asked for. */
	set(id: string, words: string[], place?: ShownPlace) {
		this.note = words.length ? { id, words, place } : null;
	}

	/** Forgets it, once it is shown. */
	done(id: string) {
		if (this.note?.id === id) this.note = null;
	}
}

export const atMatch = new AtMatch();
