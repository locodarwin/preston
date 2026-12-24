// What the keys about the notes on the screen do: set by the list of notes that shows, and
// nothing where there is none. The window's handler alone hears keys that work anywhere
// (keys/actions.ts): were they asked about twice, the second key of G then T would be one
// by itself the second time.

class Here {
	/** Shows or hides the list of notes. */
	tree = $state.raw<(() => void) | null>(null);
	/** Asks for a tag, for the note that is meant or those selected. Null for one who only reads. */
	tag = $state.raw<(() => void) | null>(null);

	/** Sets one of them, and gives back what lets go of it, unless another list has it by then. */
	set(which: 'tree' | 'tag', run: () => void): () => void {
		this[which] = run;
		return () => {
			if (this[which] === run) this[which] = null;
		};
	}
}

export const here = new Here();
