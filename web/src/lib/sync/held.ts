// The unsent edits of a session that ended while the app was open. Everything
// else on the device is deleted then (signout.ts), but these exist nowhere
// else: they wait here for the same person to sign in again, and go to that
// person's Recovered text when anyone else does. Only what the person wrote, with
// the names of the notes it was in, and only until then.
import { local, once, picturesHere, type Pending, type StoredRow } from './db';
import { engine } from './engine.svelte';

const KEY = 'preston.unsent';

export interface Held {
	user: string;
	edits: Pending[];
	/** What the edits were made in, as far as naming it goes. */
	rows?: StoredRow[];
}

/**
 * Keeps these edits for this person; false if the browser would not hold them, or someone
 * else's still wait here, which could not be put in their Recovered text.
 */
export function hold(user: string, edits: Pending[], rows: StoredRow[] = []): boolean {
	if ((held()?.user ?? user) !== user) return false;
	try {
		localStorage.setItem(KEY, JSON.stringify({ user, edits, rows } satisfies Held));
		return true;
	} catch {
		return false;
	}
}

export function dropHeld() {
	try {
		localStorage.removeItem(KEY);
	} catch {
		// Without storage nothing was held.
	}
}

/** What is held, whoever wrote it. */
export function held(): Held | null {
	try {
		const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Held> | null;
		if (!v?.user || !Array.isArray(v.edits)) return null;
		const edits = v.edits.map(({ ws, op, schema, user }) => ({ ws, op, schema, user }));
		return { user: v.user, edits, rows: Array.isArray(v.rows) ? v.rows : [] };
	} catch {
		// Unreadable is the same as none.
		return null;
	}
}

/**
 * What is held for this person already: another tab that found the
 * session over first held it, and holding again replaces it.
 */
export function heldFor(user: string): Pending[] {
	const all = held();
	return all?.user === user ? all.edits : [];
}

/**
 * The rows that name what edits were made in: their notes and subnotebooks, and the
 * fields they fill. Read before the copy goes.
 */
export async function namesOf(edits: Pending[]): Promise<StoredRow[]> {
	const out = new Map<string, StoredRow>();
	const add = async (ws: string, entity: StoredRow['entity'], id: unknown) => {
		if (typeof id !== 'string' || !id || out.has(`${ws}/${entity}/${id}`)) return null;
		const row =
			engine.replica(ws)?.get(entity, id) ??
			(await local.rows.get([ws, entity, id]).catch(() => undefined));
		if (!row) return null;
		const values = { ...row.values };
		// The start of a note's text names it when it has no title.
		if (typeof values.body === 'string') values.body = values.body.slice(0, 300);
		out.set(`${ws}/${entity}/${id}`, { ws, entity, id, values, clocks: {} });
		return values;
	};
	for (const { ws, op } of edits) {
		// Typing says which note it is in.
		const own = op.entity === 'note_update' ? null : await add(ws, op.entity, op.id);
		const noteId = op.fields.note_id ?? own?.note_id ?? (op.entity === 'note' ? op.id : null);
		await add(ws, 'note', noteId);
		const note = out.get(`${ws}/note/${noteId}`)?.values;
		await add(ws, 'subnotebook', note?.subnotebook_id);
	}
	return [...out.values()];
}

/**
 * Puts what was held for this person back among the unsent edits, for the
 * engine's start to send, and says how many. What was written in a notebook
 * they have since left goes to Recovered text.
 */
export async function release(user: string, notebooks: string[]): Promise<number> {
	const all = once(heldFor(user));
	const edits = all.filter((p) => notebooks.includes(p.ws));
	if (edits.length) await local.outbox.bulkAdd(edits);
	const left = all.filter((p) => !notebooks.includes(p.ws));
	for (const ws of new Set(left.map((p) => p.ws)))
		await engine.keepUnsent(
			ws,
			left.filter((p) => p.ws === ws)
		);
	if (held()?.user === user) dropHeld();
	// Pictures stayed where they were, and go by themselves.
	for (const ws of new Set((await picturesHere()).map((p) => p.ws)))
		if (!notebooks.includes(ws)) await (await import('./pictures')).leaveNotes(ws, 'all');
	return edits.length;
}
