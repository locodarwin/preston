// This device's copy of every notebook, its unsent edits and how far it
// has pulled, in IndexedDB. Signing out deletes it all, and the edits
// journal.ts keeps on their way in.
import Dexie, { type Table } from 'dexie';
import * as journal from './journal';
import type { Op, Row } from './replica.svelte';
import type { SubnotebookRole } from '../roles';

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
	/** Whoever made it: nobody else sends it. */
	user?: string;
}

/** A note's document as it was last seen here, for each one typed in on this device. */
export interface Written {
	ws: string;
	note: string;
	state: Uint8Array;
	rows: string[];
	clients: number[];
	at: number;
}

/** A file an import brought that is not uploaded yet: one of Files, or a note's own. */
export interface Picture {
	id: string;
	ws: string;
	file: string;
	/** The subnotebook it is a file of; empty for one that is a note's own. */
	subnotebook: string;
	/** The folder in Files it goes in; at the top when not given. */
	folder?: string;
	/** When it was kept, for one kept before what it belongs to was written. */
	since?: number;
	/** The note it is a file of: its ID is then the attachment's. */
	note?: string;
	name: string;
	mime: string;
	/** A Blob, which stays on disk, or its bytes where the browser stores no Blob (WebKit's private windows). */
	bytes: Blob | ArrayBuffer;
	/** Set when the import it came with was undone: it goes to the trash, as of then, once sent. */
	trash?: string;
}

class LocalDB extends Dexie {
	rows!: Table<StoredRow, [string, string, string]>;
	/**
	 * How far each notebook's copy has come, the sync epoch it came with, and the
	 * roles this person was given in its subnotebooks. One saved without an epoch
	 * is made again: `was` is the one it had.
	 */
	meta!: Table<
		{
			ws: string;
			seq: number;
			epoch?: string;
			was?: string;
			subnotebooks?: Record<string, SubnotebookRole>;
		},
		string
	>;
	outbox!: Table<Pending, number>;
	written!: Table<Written, [string, string]>;
	pictures!: Table<Picture, string>;

	constructor() {
		super('preston');
		this.version(1).stores({
			rows: '[ws+entity+id], ws',
			meta: 'ws',
			outbox: '++n, ws',
			written: '[ws+note], ws',
			pictures: 'id, ws'
		});
	}
}

export const local = new LocalDB();

/**
 * Deletes everything this device holds, and returns the edits that were in it. They
 * are read as they go: what another tab saves after that is still here for it to find.
 */
export async function wipeLocal(): Promise<Pending[]> {
	const kept = journal.edits();
	journal.clear();
	try {
		const { rows, meta, outbox, written, pictures } = local;
		const tables = [rows, meta, outbox, written, pictures];
		const waiting = await local.transaction('rw', tables, async () => {
			const all = await outbox.orderBy('n').toArray();
			for (const table of tables) await table.clear();
			return all;
		});
		return once([...waiting, ...kept]);
	} catch (err) {
		console.warn('Preston: the copy on this device is deleted whole:', err);
		local.close();
		await Dexie.delete('preston');
		await local.open();
		return kept;
	}
}

/** Each edit once: one on its way from the journal can be in both. */
export function once(edits: Pending[]): Pending[] {
	return [...new Map(edits.map((p) => [p.op.opId, p])).values()];
}

/**
 * The edits left unsent here, as the engine's start would find them: those in
 * IndexedDB, then those the journal kept on their way in.
 */
export async function leftUnsent(): Promise<Pending[]> {
	// The journal first: an edit leaves it once it is in the other.
	const kept = journal.edits();
	let edits: Pending[] = [];
	try {
		edits = await local.outbox.orderBy('n').toArray();
	} catch {
		// Storage blocked: nothing was kept there.
	}
	return once([...edits, ...kept]);
}
