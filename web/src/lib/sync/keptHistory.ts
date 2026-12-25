// The newest of the history of the notes opened lately, kept on this device for when there
// is no connection. All of it is on the server; this is a copy of some, so losing it loses
// nothing. It goes with its note, and at sign-out with everything else here.
import { api, call, type Schemas } from '../api/client';
import { isAnothers } from '../owner';
import { mayEdit } from '../subnotebookRole';
import { local, type KeptHistory } from './db';
import { engine } from './engine.svelte';

type Version = Schemas['NoteVersion'];

/** How many versions of a note are kept at most. The server sends fewer when they are long. */
const VERSIONS = 30;
/** Of how many notes. */
const NOTES = 40;
/** How much text of one note, in characters. */
const TEXT = 1_000_000;

/** Whether this person may read the history of a note that is here, as things are now. */
function mayRead(ws: string, noteId: string): boolean {
	const note = engine.replica(ws)?.note(noteId);
	return !!note && mayEdit(ws, note.subnotebookId);
}

/** The newest of a history that came whole, as the server cuts it. */
export function newest(all: readonly Version[]): Version[] {
	const out: Version[] = [];
	let size = 0;
	for (const v of all) {
		size += v.body.length;
		if (out.length && (out.length === VERSIONS || size > TEXT)) {
			out.push({ ...out.pop()!, more: true });
			break;
		}
		out.push(v);
	}
	return out;
}

/** Keeps the newest of a note's history: what the server has now, or what it just sent. */
export async function keepHistory(ws: string, noteId: string, all?: Version[]): Promise<boolean> {
	if (!mayRead(ws, noteId)) return false;
	const { user } = engine;
	try {
		const versions = newest(
			all ??
				(await call(
					api.GET('/notebooks/{notebookId}/notes/{noteId}/versions', {
						params: { path: { notebookId: ws, noteId }, query: { limit: VERSIONS } }
					})
				))
		);
		await local.transaction('rw', local.histories, async () => {
			// It may have gone, or they may have signed out, while it was on its way.
			if (!engine.running || engine.user !== user || isAnothers(user) || !mayRead(ws, noteId))
				return;
			await local.histories.put({ ws, note: noteId, at: Date.now(), versions });
			const those = await local.histories.orderBy('at').primaryKeys();
			await local.histories.bulkDelete(
				those.filter(([of, id], i) => i < those.length - NOTES || (of === ws && !mayRead(of, id)))
			);
		});
		return true;
	} catch {
		// No connection, or no room: there is none to look at offline, then.
		return false;
	}
}

/** What is kept of a note's history, for someone who may read it. */
export async function keptHistory(ws: string, noteId: string): Promise<KeptHistory | undefined> {
	if (!mayRead(ws, noteId)) return undefined;
	return local.histories.get([ws, noteId]).catch(() => undefined);
}

const SOON = 3000;
const AGAIN = 180_000;

/**
 * Keeps the history of a note that is open: a moment after it was opened, now and then
 * while it is written in, and once more after it is left. Returns what says that it is.
 */
export function followHistory(ws: string, noteId: string): () => void {
	let left = false;
	let kept: string | undefined;
	const look = async () => {
		const body = engine.replica(ws)?.note(noteId)?.body;
		if (engine.running && body !== undefined && body !== kept && (await keepHistory(ws, noteId)))
			kept = body;
		if (!left) timer = setTimeout(look, AGAIN);
	};
	let timer = setTimeout(look, SOON);
	return () => {
		left = true;
		clearTimeout(timer);
		// What was typed last is on the server by then. One only passed by is not kept.
		if (kept !== undefined) setTimeout(look, SOON);
	};
}
