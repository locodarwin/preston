// The note just made, until it is shown: its template's text is typed into it
// then, and the cursor goes to its title, or to its text once it has one.

/** A place in a text: its paragraph, counted from the first, and how many letters into it. */
export interface TextPlace {
	line: number;
	letter: number;
}

export interface Fresh {
	id: string;
	named: boolean;
	body: string;
	/** Where the cursor was in its text, for one that was begun elsewhere. */
	at?: number | TextPlace[];
}

class FreshNote {
	note = $state.raw<Fresh | null>(null);

	set(note: Fresh) {
		this.note = note;
	}

	/** Forgets it, once it is shown and written in. */
	done(id: string) {
		if (this.note?.id === id) this.note = null;
	}
}

export const freshNote = new FreshNote();
