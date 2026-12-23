// The note just made, until it is shown: its template's text is typed into it
// then, and the cursor goes to its title, or to its text once it has one.

export interface Fresh {
	id: string;
	named: boolean;
	body: string;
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
