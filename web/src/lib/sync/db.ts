// This device's copy of every library, its unsent edits and how far it
// has pulled, in IndexedDB. Signing out deletes it all, and the edits
// journal.ts keeps on their way in. The manuscript keeps two things of its
// own here (bookSource.svelte.ts), and an import into a bible what it still
// has to write (components/exchange/saveBible.ts), which go with the rest.
// Drafts are here too (drafts/): those not sent yet, and what is in the ones
// that were opened.
import Dexie, { type Table } from 'dexie';
import { clear as clearJournal } from './journal';
import type { Entity, Values } from './entities';
import type { Op, Row } from './replica.svelte';
import type { BookNames, BookRole, DraftSection } from '../drafts/types';

export interface StoredRow extends Row {
	ws: string;
}

export interface Pending {
	n?: number; // order of edits
	ws: string;
	op: Op;
	// The SYNC_SCHEMA it was made under; missing on edits saved before it
	// was kept (see outbox.ts). Not indexed, so no new schema version.
	schema?: number;
}

/** A section's or a page's document as it was last seen here, for each one typed in on this device. */
export interface Written {
	ws: string;
	/** Its ID: a page's too, which no section has. */
	section: string;
	state: Uint8Array;
	rows: string[];
	clients: number[];
	at: number;
}

/** A picture put in the text and not uploaded yet, or another file of a page. */
export interface Picture {
	id: string;
	ws: string;
	file: string;
	/** The project it is a file of; empty for one that is a page's own. */
	project: string;
	/** The folder in Files it goes in; at the top when not given. */
	folder?: string;
	/** When it was kept, for one kept before what it belongs to was written. */
	since?: number;
	/** The page it is a file of: its ID is then the attachment's. */
	page?: string;
	name: string;
	mime: string;
	/** A Blob, which stays on disk, or its bytes where the browser stores no Blob (WebKit's private windows). */
	bytes: Blob | ArrayBuffer;
	/** Set when the import it came with was undone: it goes to the trash, as of then, once sent. */
	trash?: string;
}

/** What an import into a bible still has to write, in pieces, or (with no rows) the import itself. */
export interface ImportPart {
	/** The import's ID, and for a piece its place in it after a slash. */
	id: string;
	ws: string;
	schema: number;
	rows?: { entity: Entity; id: string; values: Values }[];
	/** Of the import: where it goes, and what undoing it takes away. */
	about?: { name: string; made: { entity: Entity; id: string }[]; pages: number };
}

/** A draft made here that the server does not have yet, or that this device has not heard back about. */
export interface WaitingDraft {
	id: string;
	ws: string;
	project: string;
	name: string;
	note: string;
	madeAt: string;
	createdBy: string;
	words: number;
	sections: number;
	book: BookNames;
	/** The last edit made before it, by its place in the outbox: the draft goes after it. */
	after: number;
	/** Put in the trash before it went: done once the server has it. */
	deletedAt: string | null;
	/** What it was called when it was first sent, which is what the server keeps. */
	tried?: { name: string; note: string };
	/**
	 * What was changed about it here since it was made. A name changed and changed
	 * back is as it was first sent, and may be another one on the server.
	 */
	changed?: ('name' | 'note' | 'deletedAt')[];
	/** The server answered, and is too old to have drafts: it waits for an update of it. */
	oldServer?: boolean;
	/** The server has it. It leaves here when its row has come. */
	sent?: boolean;
	/** The server would not take it, in its words. */
	problem?: string;
}

/** What a draft kept here has in it, but for the texts. */
export interface DraftList {
	id: string;
	ws: string;
	project: string;
	sections: DraftSection[];
}

/** A text that drafts of a project have, once however many have it. */
export interface DraftText {
	ws: string;
	project: string;
	hash: string;
	text: string;
}

/** How many words came and went between two drafts, which never changes. */
export interface DraftWords {
	/** The IDs of the two, with a slash between. */
	pair: string;
	ws: string;
	added: number;
	removed: number;
}

class LocalDB extends Dexie {
	rows!: Table<StoredRow, [string, string, string]>;
	// epoch and books are not indexed, so adding them needed no new schema
	// version: a copy saved before them simply has none, and bootstraps again.
	meta!: Table<
		{ ws: string; seq: number; epoch?: string; books?: Record<string, BookRole> },
		string
	>;
	outbox!: Table<Pending, number>;
	written!: Table<Written, [string, string]>;
	pictures!: Table<Picture, string>;
	imports!: Table<ImportPart, string>;
	drafts!: Table<WaitingDraft, string>;
	draftLists!: Table<DraftList, string>;
	draftTexts!: Table<DraftText, [string, string]>;
	draftWords!: Table<DraftWords, string>;

	constructor() {
		super('preston');
		this.version(1).stores({
			rows: '[ws+entity+id], ws',
			meta: 'ws',
			outbox: '++n, ws'
		});
		this.version(2).stores({ written: '[ws+section], ws', pictures: 'id, ws' });
		this.version(3).stores({ imports: 'id, ws' });
		this.version(4).stores({
			drafts: 'id, ws',
			draftLists: 'id, ws',
			draftTexts: '[project+hash], ws',
			draftWords: 'pair, ws'
		});
	}
}

export const local = new LocalDB();

/** Deletes everything this device holds. */
export async function wipeLocal() {
	clearJournal();
	local.close();
	await Dexie.delete('preston');
	await local.open();
}
