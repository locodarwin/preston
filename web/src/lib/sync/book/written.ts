// What this device wrote, so that words lost while the book was closed are
// still found. While it is open, lost words show as an update comes in
// (sectionDoc.ts). But rows also arrive while the app is on another page, and
// a document built afterwards from all of them looks as if the words had never
// been there. So each section typed in here has its document kept as it was
// last seen, and what has come since is held against it, once. A page's is
// kept the same way (lostInPages.svelte.ts).
import * as Y from 'yjs';
import { receive, wordsAdded, type Dropped } from '../../manuscript/lost';
import { local, type Written } from '../db';
import { merged, type DocRow } from '../docRows';

/** How long a section is remembered after it was last typed in here. */
const REMEMBERED = 90 * 24 * 60 * 60 * 1000;

function documentOf(update: Uint8Array | null): Y.Doc {
	const doc = new Y.Doc();
	if (update) Y.applyUpdate(doc, update);
	return doc;
}

/** The words of ours that the rows since a note was made took away. */
export function lostSince(note: Written, rows: DocRow[]): Dropped[] {
	const seen = new Set(note.rows);
	const update = merged(rows.filter((r) => !seen.has(r.id)));
	if (!update) return [];
	const doc = documentOf(note.state);
	const ours = new Set(note.clients);
	const lost = receive(doc, update, null).filter((d) => ours.has(d.client));
	doc.destroy();
	return lost;
}

/**
 * The words typed here in a section that went to the trash without them:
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

/** What a note is made from: a section's document or a page's. */
export interface Noted {
	readonly id: string;
	readonly ydoc: Y.Doc;
	readonly applied: ReadonlySet<string>;
	readonly clients: ReadonlySet<number>;
}

/** Whether a note would not say of everything typed here that it was: the app may close at any moment. */
export const lacksWriter = (note: Written | undefined, clients: ReadonlySet<number>) =>
	!note || [...clients].some((c) => !note.clients.includes(c));

/** Notes a document as it is now. */
export function noteOf(ws: string, doc: Noted, before?: Written): Written {
	const clients = new Set([...(before?.clients ?? []), ...doc.clients]);
	return {
		ws,
		section: doc.id,
		state: Y.encodeStateAsUpdate(doc.ydoc),
		rows: [...doc.applied],
		clients: [...clients],
		at: Date.now()
	};
}

// Without storage there is nothing to find lost words by, and everything else
// goes on: each of these says so and no more.

export async function writtenIn(ws: string, sections: string[]): Promise<Written[]> {
	try {
		const all = await local.written.bulkGet(sections.map((s) => [ws, s] as [string, string]));
		return all.filter((w) => w !== undefined);
	} catch (err) {
		console.warn('Preston: notes of what was written here could not be read:', err);
		return [];
	}
}

/**
 * Keeps notes. With `unread`, one that was here already has not been held against
 * what has come since: it stays as it was, and only learns who else typed there.
 */
export async function keepWritten(notes: Written[], unread = false) {
	if (!notes.length) return;
	try {
		await local.transaction('rw', local.written, async () => {
			const had = await local.written.bulkGet(notes.map((n) => [n.ws, n.section]));
			// Another tab may have typed there too, and those words are as much this device's.
			await local.written.bulkPut(
				notes.map((n, i) => ({
					...((unread && had[i]) || n),
					at: n.at,
					clients: [...new Set([...(had[i]?.clients ?? []), ...n.clients])]
				}))
			);
		});
	} catch (err) {
		console.warn('Preston: a note of what was written here could not be kept:', err);
	}
}

export async function forgetWritten(ws: string, sections: string[]) {
	try {
		await local.written.bulkDelete(sections.map((s) => [ws, s] as [string, string]));
	} catch (err) {
		console.warn('Preston: a note of what was written here could not be deleted:', err);
	}
}

export const isOld = (note: Written, now = Date.now()) => now - note.at > REMEMBERED;
