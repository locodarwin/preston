// The edits on their way into IndexedDB, kept in localStorage first.
// Writing to IndexedDB takes a moment, and a page that reloads or closes
// in that moment aborts the write: an edit that already showed (a
// delete with its Undo toast) would be gone. localStorage is written at
// once, so each edit is kept here before it shows, cleared once
// IndexedDB has it, and put into IndexedDB the next time the engine
// starts if it never got there. An edit kept twice is harmless: the
// server takes an op once by its opId, and a row keeps each field's
// newest write (merge).
import type { Op, Part, Row } from './replica.svelte';

const KEY = 'preston.journal';

export interface Entry {
	/** This entry, so the edit that wrote it can clear it. */
	key: string;
	ws: string;
	ops: Op[];
	/** What they changed. */
	rows: Part[];
	schema: number;
	/** Whoever made them. */
	user?: string;
	/** An edit it takes the place of (engine.svelte.ts). */
	over?: string;
}

function read(): Entry[] {
	try {
		const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		return Array.isArray(v)
			? v.filter(
					(e): e is Entry =>
						!!e &&
						typeof e.key === 'string' &&
						typeof e.ws === 'string' &&
						Array.isArray(e.ops) &&
						Array.isArray(e.rows)
				)
			: [];
	} catch {
		return [];
	}
}

function write(list: Entry[]) {
	if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
	else localStorage.removeItem(KEY);
}

/** Those there was no room for: they are in this page, and nowhere else. */
let page: Entry[] = [];

/**
 * Keeps an edit until IndexedDB has it. False when it could not be kept
 * (storage full or blocked): it is then only in this page, until there is room (again).
 */
export function keep(entry: Entry): boolean {
	page.push(entry);
	return again();
}

/** Tries to keep what there was no room for. True once all of it is. */
export function again(): boolean {
	try {
		while (page.length) {
			write([...read(), page[0]]);
			page = page.slice(1);
		}
		return true;
	} catch {
		return false;
	}
}

/** What only this page has. */
export const onPage = (): readonly Entry[] => page;

/** IndexedDB has the edit. */
export function done(key: string) {
	page = page.filter((e) => e.key !== key);
	try {
		const list = read();
		const rest = list.filter((e) => e.key !== key);
		if (rest.length !== list.length) write(rest);
	} catch {
		// storage blocked: nothing was kept
	}
}

/** The edits kept and never cleared, oldest first. */
export function unfinished(): Entry[] {
	return read();
}

/** The same, edit by edit, as the outbox has them. */
export function edits(): { ws: string; op: Op; schema: number; user?: string }[] {
	return [...read(), ...page].flatMap(({ ws, ops, schema, user }) =>
		ops.map((op) => ({ ws, op, schema, user }))
	);
}

/** Forgets what was kept of these edits. */
export function dropEdits(ids: ReadonlySet<string>) {
	const stays = (e: Entry) => !e.ops.every((op) => ids.has(op.opId));
	page = page.filter(stays);
	try {
		write(read().filter(stays));
	} catch {
		// storage blocked
	}
}

/** Forgets every edit kept: signing out, or once they are in IndexedDB. */
export function clear(keys?: string[]) {
	page = keys ? page.filter((e) => !keys.includes(e.key)) : [];
	try {
		if (!keys) localStorage.removeItem(KEY);
		else write(read().filter((e) => !keys.includes(e.key)));
	} catch {
		// storage blocked
	}
}

/**
 * A kept row merged into the one IndexedDB holds: each field takes the
 * newer write, by its clock, so a kept edit never undoes a later one.
 */
export function merge(stored: Row | undefined, kept: Row): Row {
	if (!stored) return kept;
	const values = { ...stored.values };
	const clocks = { ...stored.clocks };
	for (const [name, clock] of Object.entries(kept.clocks)) {
		if (clocks[name] === undefined || clock > clocks[name]) {
			values[name] = kept.values[name];
			clocks[name] = clock;
		}
	}
	return { ...stored, values, clocks };
}
