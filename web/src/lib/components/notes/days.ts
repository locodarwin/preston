// What the page of daily notes tells the list and the note beside it.
import type { Snippet } from 'svelte';
import type { MenuSource } from '../../contextMenu.svelte';
import type { Note, NoteField } from '../../sync/entities';

/** What a note that is not made yet shows. */
export interface Unmade {
	/** What the place it will be in is called. */
	place: string;
	fields?: NoteField[];
	/** The text it starts with, as a Yjs update (daily/start.ts). */
	begin: string | null;
	/** Why it can't be moved, deleted or linked to. */
	why: string;
}

export interface Days {
	/** The daily notes, the newest first, each with those under it, and what else is kept with them. */
	list: Note[];
	/** The IDs of those under a day. */
	under: ReadonlySet<string>;
	/** The one shown, made or not. */
	note?: Note;
	unmade?: Unmade;
	/** Whether a phone shows the list, and not a day. */
	listed: boolean;
	menu?: MenuSource;
	open: (noteId: string) => Promise<void> | void;
	showToday: () => void;
	showList: () => void;
	over?: Snippet;
	end?: Snippet;
	/** In a day's place when its note is in the trash. */
	gone?: Snippet;
}
