import { untrack } from 'svelte';
import type { Filter } from './find/match';

/** What the export dialog is about: a notebook, a subnotebook in it, or some of its notes. */
export interface Exporting {
	ws: string;
	name: string;
	subnotebookId?: string;
	noteIds?: string[];
}
/** Where an import goes, unless another place is chosen. */
export interface Importing {
	ws: string;
	name: string;
	subnotebookId?: string;
}

/** The subnotebook dialog: a new one, or the details of one there is. */
export type SubnotebookForm = { id: string } | Record<string, never>;

// Which overlay is open: the command palette, search and the name of one, the shortcut
// help, the Quick note, or the dialog for a subnotebook or for who it is shared with. One at a time.
class UI {
	overlay = $state<
		| null
		| 'palette'
		| 'search'
		| 'ask'
		| 'help'
		| 'subnotebook'
		| 'share'
		| 'save'
		| 'quick'
		| 'export'
		| 'import'
	>(null);
	subnotebook = $state.raw<SubnotebookForm>({});
	/** The subnotebook the share dialog is about. */
	sharing = $state('');
	/** The search that is being given a name: one that is asked, or a saved one. */
	saving = $state.raw<{ id: string } | { query: string; filters: Filter[] }>({ id: '' });
	exporting = $state.raw<Exporting>({ ws: '', name: '' });
	importing = $state.raw<Importing>({ ws: '', name: '' });
	/** What search opens with, where that is not what it was last asked. */
	asked = $state.raw<string | null>(null);
	/** What Ask your notes opens with, where that is not what it was last asked. */
	question = $state.raw<string | null>(null);

	open(which: 'palette' | 'help' | 'quick') {
		this.overlay = which;
	}

	/** Opens search, with some words in it if any are given. */
	search(words: string | null = null) {
		this.asked = words;
		this.overlay = 'search';
	}

	/** Opens Ask your notes, with a question in it if one is given. */
	ask(question: string | null = null) {
		this.question = question;
		this.overlay = 'ask';
	}

	/** Asks for the name of a search to save, or another for a saved one. */
	saveSearch(which: UI['saving']) {
		this.saving = which;
		this.overlay = 'save';
	}

	/** Asks for a new subnotebook. */
	newSubnotebook() {
		this.subnotebook = {};
		this.overlay = 'subnotebook';
	}

	editSubnotebook(id: string) {
		this.subnotebook = { id };
		this.overlay = 'subnotebook';
	}

	shareSubnotebook(id: string) {
		this.sharing = id;
		this.overlay = 'share';
	}

	exportFrom(what: Exporting) {
		this.exporting = what;
		this.overlay = 'export';
	}

	importInto(where: Importing) {
		this.importing = where;
		this.overlay = 'import';
	}

	close() {
		this.overlay = null;
	}
}

export const ui = new UI();

/** True when a key press belongs to whatever the person is typing in. */
export function typing(e: KeyboardEvent): boolean {
	const t = e.target as HTMLElement | null;
	const field = t?.closest('input, textarea, select, [contenteditable="true"]');
	// For a frame after a dialog closes, the field in it still has the keys.
	return Boolean(field && !field.closest('dialog:not([open])'));
}

// What the phone's frame shows around a page: the top bar and the tab bar
// (the app layout draws them). A page that needs the whole screen (an open
// file, say) asks for it; the call returns what puts it back, so
// `$effect(() => immersive())` holds it while the component lives. Counted,
// so two parts asking at once both have to let go, and untracked, so an
// effect that asks doesn't run again on its own change. Only a phone
// (max-width: 720px) reads it. Kept here, in a module every page loads, so
// the lazy parts that ask cost no chunk.
let wholeScreen = $state(0);

export const phoneChrome = {
	/** Whether a page has the whole screen: no top bar or tabs. */
	get immersive() {
		return wholeScreen > 0;
	}
};

/** Counts one ask on a counter, and returns what takes it back, once. */
function hold(add: (n: number) => void): () => void {
	untrack(() => add(1));
	let done = false;
	return () => {
		if (!done) untrack(() => add(-1));
		done = true;
	};
}

/** Gives the page the whole screen until the returned function is called. */
export function immersive(): () => void {
	return hold((n) => (wholeScreen += n));
}
