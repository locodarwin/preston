// Where the pages of an import go. The app's own data model is behind this: the dialog reads files and shows what they hold, and a target keeps them.
import type { DetailedPages } from '../../import/details';
import type { Notice } from '../../import/types';

export interface SavedPages {
	/** What could not be kept. */
	notices: Notice[];
	/** Takes back all of it. */
	undo: () => Promise<void>;
}

export interface PagesTarget {
	/** What it is called: "Kitchen remodel". */
	name: string;
	/**
	 * Keeps every page and file, as one step. Pages come parents first. In a
	 * body, "import-page:<path>" links to a page of the import, or to a planned
	 * one, and "import:<name>" to one of its files. Throws the signal's reason,
	 * with nothing kept, when it was stopped.
	 */
	save(
		pages: DetailedPages,
		options: { signal: AbortSignal; onProgress: (fraction: number) => void }
	): Promise<SavedPages>;
}
