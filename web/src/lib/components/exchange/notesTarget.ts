// Where the notes of an import go. The app's own data model is behind this: the dialog reads files and shows what they hold, and a target keeps them.
import type { DetailedNotes } from '../../import/details';
import type { Notice } from '../../import/types';

export interface SavedNotes {
	/** What could not be kept. */
	notices: Notice[];
	/** Takes back all of it. */
	undo: () => Promise<void>;
}

export interface NotesTarget {
	/** What it is called: "Kitchen remodel". */
	name: string;
	/**
	 * Keeps every note and file, as one step. Notes come parents first. In a
	 * body, "import-note:<path>" links to a note of the import, or to a planned
	 * one, and "import:<name>" to one of its files. Throws the signal's reason,
	 * with nothing kept, when it was stopped.
	 */
	save(
		notes: DetailedNotes,
		options: { signal: AbortSignal; onProgress: (fraction: number) => void }
	): Promise<SavedNotes>;
}
