// The page just made, until it is shown: its template's text is typed into it
// then, and the cursor goes to its title, or to its text once it has one.

export interface Fresh {
	id: string;
	named: boolean;
	body: string;
}

class FreshPage {
	page = $state.raw<Fresh | null>(null);

	set(page: Fresh) {
		this.page = page;
	}

	/** Forgets it, once it is shown and written in. */
	done(id: string) {
		if (this.page?.id === id) this.page = null;
	}
}

export const freshPage = new FreshPage();
