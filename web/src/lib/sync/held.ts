// The unsent edits of a session that ended while the app was open. Everything
// else on the device is deleted then (signout.ts), but these exist nowhere
// else: they wait here for the same person to sign in again, and go when
// anyone else does. Only what the person typed, and only until then.
import { local, type Pending } from './db';
import { engine } from './engine.svelte';

const KEY = 'preston.unsent';

/** Keeps these edits for this person; false if the browser would not hold them. */
export function hold(user: string, edits: Pending[]): boolean {
	try {
		localStorage.setItem(KEY, JSON.stringify({ user, edits }));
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

function read(user: string): Pending[] {
	let held: { user?: string; edits?: Pending[] } | null = null;
	try {
		held = JSON.parse(localStorage.getItem(KEY) ?? 'null');
	} catch {
		// Unreadable is the same as none.
	}
	if (!held || held.user !== user || !Array.isArray(held.edits)) return [];
	return held.edits;
}

/**
 * What is held for this person already: another tab that found the
 * session over first held it, and holding again replaces it.
 */
export function heldFor(user: string): Pending[] {
	return read(user).map(({ ws, op, schema }) => ({ ws, op, schema }));
}

/**
 * Puts what was held for this person back among the unsent edits, for the
 * engine's start to send, and says how many. What was written in a notebook
 * they have since left goes to Recovered text.
 */
export async function release(user: string, notebooks: string[]): Promise<number> {
	const held = read(user).map(({ ws, op, schema }) => ({ ws, op, schema }));
	const edits = held.filter((p) => notebooks.includes(p.ws));
	if (edits.length) await local.outbox.bulkAdd(edits);
	const left = held.filter((p) => !notebooks.includes(p.ws));
	for (const ws of new Set(left.map((p) => p.ws)))
		await engine.keepUnsent(
			ws,
			left.filter((p) => p.ws === ws)
		);
	dropHeld();
	return edits.length;
}
