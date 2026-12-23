// The rows of a live document, a section's or a page's: Yjs updates as text.
import * as Y from 'yjs';
import type { Row } from './replica.svelte';

/** A row of a document: its ID and its update as it is stored. */
export interface DocRow {
	id: string;
	data: string;
}

export const docRows = (rows: Pick<Row, 'id' | 'values'>[]): DocRow[] =>
	rows.map((r) => ({ id: r.id, data: typeof r.values.data === 'string' ? r.values.data : '' }));

export function toBase64(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000)
		s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
	const s = atob(text);
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
	return out;
}

/** The updates of these rows as one, or null when there are none to read. */
export function merged(rows: DocRow[]): Uint8Array | null {
	const all: Uint8Array[] = [];
	for (const r of rows) {
		if (!r.data) continue;
		try {
			const update = fromBase64(r.data);
			Y.decodeUpdate(update);
			all.push(update);
		} catch (err) {
			console.warn('Preston: a row of a document could not be read', r.id, err);
		}
	}
	return all.length > 1 ? Y.mergeUpdates(all) : (all[0] ?? null);
}

/**
 * Has what waits in a document tried again by the next update, whatever that
 * brings. Something that came before what it stands on waits for it, and Yjs
 * notes what for; but not rightly when that person's next words wait too (yjs
 * 13.6.33, integrateStructs), and then words stay out of sight that are there.
 */
export function tryWaiting(doc: Y.Doc) {
	// No document is as short as this, so it has always come.
	doc.store.pendingStructs?.missing.set(0, -1);
}

/**
 * Whether something in a row says it stands on what the same person had not
 * typed yet. Only a damaged one does, and Yjs stops at it halfway through.
 */
const isAheadOfItself = (s: Y.Item) =>
	[s.origin, s.rightOrigin, s.parent].some(
		(id) => id instanceof Y.ID && id.client === s.id.client && id.clock >= s.id.clock
	);

/**
 * Whether what a row deletes is not listed first to last, or some of it is
 * nothing. Only in a damaged one, and Yjs garbles such a list when it has to wait.
 */
const isOutOfOrder = (deleted: { clock: number; len: number }[]) =>
	deleted.some(
		({ clock, len }, i) => !len || (i > 0 && clock < deleted[i - 1].clock + deleted[i - 1].len)
	);

/**
 * The rows as one update, when that leaves nothing to choose: each can be read
 * whole and makes sense, and no two have the same letters. They seldom do, since
 * a row is what was typed since the last one. If they do and one of them is
 * damaged, it would matter which was taken.
 */
function asOne(rows: DocRow[]): Uint8Array | null {
	const all: Uint8Array[] = [];
	const runs = new Map<number, { from: number; to: number }[]>();
	try {
		for (const r of rows) {
			const update = fromBase64(r.data);
			const { structs, ds } = Y.decodeUpdate(update);
			if ([...ds.clients.values()].some(isOutOfOrder)) return null;
			for (const s of structs) {
				if (s instanceof Y.Skip) continue;
				if (s instanceof Y.Item && isAheadOfItself(s)) return null;
				const { client, clock } = s.id;
				const of = runs.get(client) ?? [];
				if (!of.length) runs.set(client, of);
				const last = of[of.length - 1];
				if (last?.to === clock) last.to += s.length;
				else of.push({ from: clock, to: clock + s.length });
			}
			all.push(update);
		}
	} catch {
		return null;
	}
	for (const of of runs.values()) {
		of.sort((a, b) => a.from - b.from);
		if (of.some((run, i) => i > 0 && run.from < of[i - 1].to)) return null;
	}
	return all.length ? Y.mergeUpdates(all) : null;
}

/**
 * Puts the rows of a document into one with nothing in it yet, where there is
 * nothing to lose. They go in as one if they can: their IDs are in no order, so
 * one by one most wait for another, and Yjs goes through all that wait each time
 * one comes. What it comes to is the same (docRows.spec.ts). Says how many could
 * be read.
 */
export function putIn(doc: Y.Doc, rows: DocRow[], origin: unknown): number {
	const some = rows.filter((r) => r.data);
	let read = some.length;
	doc.transact(() => {
		try {
			const update = asOne(some);
			if (update) Y.applyUpdate(doc, update, origin);
			// Two damaged rows that wait for each other can cost what else waits, so with
			// anything waiting each goes in by itself too: what is in already is passed over.
			if (update && !doc.store.pendingStructs && !doc.store.pendingDs) return;
		} catch (err) {
			console.warn('Preston: the rows of a document could not be read together:', err);
		}
		for (const r of some) {
			try {
				tryWaiting(doc);
				Y.applyUpdate(doc, fromBase64(r.data), origin);
			} catch (err) {
				read--;
				console.warn('Preston: a row of a document could not be read', r.id, err);
			}
		}
	}, origin);
	return read;
}
