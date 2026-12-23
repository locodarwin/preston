// Where the pages of an import go. The bible's own data model is behind this:
// the dialog reads files and shows what they hold, and a target keeps them.
import type { Notice } from '../../book/types';
import type { DetailedPages } from '../../import/details';

export interface SavedPages {
	/** What could not be kept. */
	notices: Notice[];
	/** Takes back all of it. */
	undo: () => Promise<void>;
}

export interface BibleTarget {
	/** What it is called: "The Tide Clerk’s story bible". */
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
