// What this device wrote, so that words lost while a note was closed are
// still found. While it is open, lost words show as an update comes in
// (docs.ts). But rows also arrive while the app is on another note, and
// a document built afterwards from all of them looks as if the words had never
// been there. So each note typed in here has its document kept as it was
// last seen, and what has come since is held against it, once
// (lostInNotes.svelte.ts).
import * as Y from 'yjs';
import { local, type Written } from './db';
import { merged, type DocRow } from './docRows';
import { receive, wordsAdded, type Dropped } from './lost';

/** How long a note is remembered after it was last typed in here. */
const REMEMBERED = 90 * 24 * 60 * 60 * 1000;

function documentOf(update: Uint8Array | null): Y.Doc {
	const doc = new Y.Doc();
	if (update) Y.applyUpdate(doc, update);
	return doc;
}

/**
 * The words of ours that the rows since a record was made took away. Those whose line was
 * written again elsewhere go along, if `send` is there to take the edit that does it.
 */
export function lostSince(
	record: Written,
	rows: DocRow[],
	send?: (update: Uint8Array) => void
): Dropped[] {
	const seen = new Set(record.rows);
	const update = merged(rows.filter((r) => !seen.has(r.id)));
	if (!update) return [];
	const doc = documentOf(record.state);
	const ours = new Set(record.clients);
	const follow = send && { is: (client: number) => ours.has(client), send };
	const lost = receive(doc, update, null, follow).filter((d) => ours.has(d.client));
	doc.destroy();
	return lost;
}

/**
 * The words typed here in a note that went to the trash without them:
 * those in rows of ours that whoever put it there had not had.
 */
export function wordsUnheard(rows: DocRow[], ours: ReadonlySet<string>): Dropped[] {
	const update = merged(rows.filter((r) => ours.has(r.id)));
	if (!update) return [];
	const doc = documentOf(merged(rows.filter((r) => !ours.has(r.id))));
	const added = wordsAdded(doc, update);
	doc.destroy();
	return added;
}

/** What a record is made from: a note's document. */
export interface Recorded {
	readonly id: string;
	readonly ydoc: Y.Doc;
	readonly applied: ReadonlySet<string>;
	readonly clients: ReadonlySet<number>;
}

/** Whether a record would not say of everything typed here that it was: the app may close at any moment. */
export const lacksClient = (record: Written | undefined, clients: ReadonlySet<number>) =>
	!record || [...clients].some((c) => !record.clients.includes(c));

/** Records a document as it is now. */
export function recordOf(ws: string, doc: Recorded, before?: Written): Written {
	const clients = new Set([...(before?.clients ?? []), ...doc.clients]);
	return {
		ws,
		note: doc.id,
		state: Y.encodeStateAsUpdate(doc.ydoc),
		rows: [...doc.applied],
		clients: [...clients],
		at: Date.now()
	};
}

// Without storage there is nothing to find lost words by, and everything else
// goes on: each of these says so and no more.

export async function keepWritten(records: Written[]) {
	if (!records.length) return;
	try {
		await local.transaction('rw', local.written, async () => {
			const had = await local.written.bulkGet(records.map((n) => [n.ws, n.note]));
			// Another tab may have typed there too, and those words are as much this device's.
			await local.written.bulkPut(
				records.map((n, i) => ({
					...n,
					clients: [...new Set([...(had[i]?.clients ?? []), ...n.clients])]
				}))
			);
		});
	} catch (err) {
		console.warn('Preston: a record of what was written here could not be kept:', err);
	}
}

export async function forgetWritten(ws: string, notes: string[]) {
	try {
		await local.written.bulkDelete(notes.map((p) => [ws, p] as [string, string]));
	} catch (err) {
		console.warn('Preston: a record of what was written here could not be deleted:', err);
	}
}

export const isOld = (record: Written, now = Date.now()) => now - record.at > REMEMBERED;
