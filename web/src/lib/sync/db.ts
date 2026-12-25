// This device's copy of every notebook, its unsent edits and how far it
// has pulled, in IndexedDB. Signing out deletes it all, and the edits
// journal.ts keeps on their way in.
import Dexie, { type Table } from 'dexie';
import { deviceOwner } from '../owner';
import * as journal from './journal';
import type { Schemas } from '../api/client';
import type { Edit, Op, OpResult, Row } from './replica.svelte';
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
	/** It was sent, and the server may have it: no later one takes its place. */
	sent?: true;
}

/**
 * An edit the server refused. The window that sent it undoes it in `rows`, and
 * each window undoes it in what it holds itself, whichever of them it was made in.
 */
export interface TakenBack {
	n?: number;
	ws: string;
	/** Which fields it set; not what to, which Recovered text has. */
	edit: Edit;
	/** The note it was to, or to something on. */
	note: string | null;
	/** What the server has in those fields, or nothing when it does not have the row. */
	server: OpResult['row'];
	/** The row is not there for this person: all of it goes, and with a note all that is on it. */
	lacking: boolean;
	/** The server did not say what it has: the notebook's copy is made again. */
	unsaid: boolean;
	/**
	 * It was not refused, but taken with this clock in place of its own, which was wrong. What
	 * came for its fields meanwhile was held against the wrong one, so the copy is made again.
	 */
	redated?: string;
	/**
	 * Nor was it: it was not sent before its note went out of sight, and is in Recovered text.
	 * The note had gone by the change after this one.
	 */
	away?: number;
	at: number;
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

/** The newest of a note's history, as the server had it at a time (keptHistory.ts). */
export interface KeptHistory {
	ws: string;
	note: string;
	at: number;
	versions: Schemas['NoteVersion'][];
}

/** A picture put in a note, or a file an import brought, that is not uploaded yet. */
export interface Picture {
	id: string;
	ws: string;
	/** Whoever added it: nobody else is shown it, or sends it. */
	user: string;
	file: string;
	/** The subnotebook it is a file of; empty for one that is a note's own. */
	subnotebook: string;
	/** The folder in Files it goes in; at the top when not given. */
	folder?: string;
	/** When it was kept, for one kept before what it belongs to was written. */
	since?: number;
	/** The note it is a file of: its ID is then the attachment's. Empty for one of Files. */
	note: string;
	name: string;
	mime: string;
	/** A Blob, which stays on disk, or its bytes where the browser stores no Blob (WebKit's private windows). */
	bytes: Blob | ArrayBuffer;
	/** Set when the import it came with was undone: it goes to the trash, as of then, once sent. */
	trash?: string;
}

/** A voice note as it is recorded, until it is whole and one of the files that wait (recording/store.ts). */
export interface Recording {
	id: string;
	ws: string;
	/** Whoever records it. */
	user: string;
	note: string;
	name: string;
	mime: string;
}
/** A few seconds of a recording. */
export interface Piece {
	of: string;
	/** Which it is, from 0. */
	n: number;
	/** How long the recording is with it, in milliseconds. */
	ms: number;
	bytes: ArrayBuffer;
}

/**
 * How far a notebook's copy has come, the sync epoch it came with, and the
 * roles this person was given in its subnotebooks. One saved without an epoch
 * is made again: `was` is the one it had.
 */
export interface Meta {
	ws: string;
	seq: number;
	epoch?: string;
	was?: string;
	subnotebooks?: Record<string, SubnotebookRole>;
}

class LocalDB extends Dexie {
	rows!: Table<StoredRow, [string, string, string]>;
	meta!: Table<Meta, string>;
	outbox!: Table<Pending, number>;
	takenBack!: Table<TakenBack, number>;
	written!: Table<Written, [string, string]>;
	pictures!: Table<Picture, string>;
	histories!: Table<KeptHistory, [string, string]>;
	recordings!: Table<Recording, string>;
	pieces!: Table<Piece, [string, number]>;

	constructor() {
		super('preston');
		this.version(1).stores({
			rows: '[ws+entity+id], ws',
			meta: 'ws',
			outbox: '++n, ws',
			written: '[ws+note], ws',
			pictures: 'id, ws'
		});
		// What is known of one without reading it.
		this.version(2)
			.stores({ pictures: 'id, ws, [user+ws+note]' })
			.upgrade((tx) =>
				tx
					.table<Picture>('pictures')
					.toCollection()
					.modify((p) => {
						p.user = deviceOwner() ?? '';
						p.note ??= '';
					})
			);
		this.version(3).stores({ takenBack: '++n, ws, edit.hlc' });
		this.version(4).stores({ takenBack: '++n, ws, edit.opId' });
		this.version(5).stores({ histories: '[ws+note], ws, at' });
		this.version(6).stores({ recordings: 'id', pieces: '[of+n], of' });
	}
}

export const local = new LocalDB();

/** What is known of a picture that waits here without reading it. */
export interface Waits {
	id: string;
	user: string;
	ws: string;
	note: string;
}

/** A waiting picture's bytes, however this browser stores them. */
export const blobOf = (p: Picture): Blob =>
	p.bytes instanceof Blob ? p.bytes : new Blob([p.bytes], { type: p.mime });

/** The pictures waiting here, or a person's in one notebook, without reading them: each may be 25 MB. */
export async function picturesHere(ws?: string, user?: string): Promise<Waits[]> {
	const all: Waits[] = [];
	await local.pictures.orderBy('[user+ws+note]').eachKey((key, { primaryKey: id }) => {
		const [user, ws, note] = key as unknown as string[];
		all.push({ id, user, ws, note });
	});
	return all.filter((p) => (ws ?? p.ws) === p.ws && (user ?? p.user) === p.user);
}

/**
 * Deletes everything this device holds, and returns the edits that were in it. They
 * are read as they go: what another tab saves after that is still here for it to find.
 * A picture that is to stay for whoever added it is left where it is.
 */
export async function wipeLocal(stays: (p: Waits) => boolean = () => false): Promise<Pending[]> {
	const kept = journal.edits();
	journal.clear();
	try {
		const { rows, meta, outbox, takenBack, written, pictures, histories } = local;
		const { recordings, pieces } = local;
		const emptied = [rows, meta, outbox, takenBack, written, histories];
		const tables = [...emptied, pictures, recordings, pieces];
		const waiting = await local.transaction('rw', tables, async () => {
			const all = await outbox.orderBy('n').toArray();
			const stay = new Set((await picturesHere()).filter(stays).map((p) => p.id));
			const going = await pictures.toCollection().primaryKeys();
			await pictures.bulkDelete(going.filter((id) => !stay.has(id)));
			for (const r of await recordings.toArray()) {
				if (stays(r)) continue;
				await recordings.delete(r.id);
				await pieces.where('of').equals(r.id).delete();
			}
			for (const table of emptied) await table.clear();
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

/** Whether any of a copy is here, of whoever. */
export const hasRows = async (): Promise<boolean> => {
	try {
		return (await local.meta.count()) + (await local.rows.count()) > 0;
	} catch {
		// Storage blocked: there is none.
		return false;
	}
};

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
