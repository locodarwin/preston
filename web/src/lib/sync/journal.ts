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

export const KEY = 'preston.journal';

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
	/**
	 * The window that has them in its hands, or '' once it is closed. Those of an older
	 * version of the app don't say.
	 */
	by?: string;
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

/** What later edits may build on: the rows an edit changes, and the note whose text it does. */
const idsOf = (ops: readonly Op[]) =>
	ops.flatMap((op) => [
		op.id,
		...(op.entity === 'note_update' ? [String(op.fields.note_id ?? '')] : [])
	]);

/**
 * Does something with each of the edits there is room for, in the order made. A large one
 * that has no room does not keep back the small ones after it, but for those that change
 * the same or belong to it: they would come before what they build on. Says which are left.
 */
export async function whereRoom<T extends { ops: Op[] }>(
	list: readonly T[],
	put: (one: T) => Promise<boolean>
): Promise<T[]> {
	const left = new Left<T>();
	for (const one of list) if (!left.takes(one) && !(await put(one))) left.failed(one);
	return left.all;
}

/** How many edits are tried, however small the ones there is no room for: there may be none at all. */
const TRIES = 5;

class Left<T extends { ops: Op[] }> {
	all: T[] = [];
	#ids = new Set<string>();
	#least = Infinity;
	#tries = 0;

	/** Takes one that is not worth a try: it builds on another, or is no smaller than those. */
	takes(one: T): boolean {
		const isIn = (v: unknown) => typeof v === 'string' && this.#ids.has(v);
		const builds = one.ops.some((op) => isIn(op.id) || Object.values(op.fields).some(isIn));
		const isTaken = builds || (this.#tries >= TRIES && sizeOf(one) >= this.#least);
		if (isTaken) this.#add(one);
		return isTaken;
	}
	failed(one: T) {
		this.#tries++;
		this.#least = Math.min(this.#least, sizeOf(one));
		this.#add(one);
	}
	#add(one: T) {
		this.all.push(one);
		for (const id of idsOf(one.ops)) if (id) this.#ids.add(id);
	}
}
const sizeOf = (one: object) => JSON.stringify(one).length;

/** Tries to keep what there was no room for. True once all of it is. */
export function again(): boolean {
	const left = new Left<Entry>();
	for (const e of page) {
		if (left.takes(e)) continue;
		try {
			write([...read(), e]);
		} catch {
			left.failed(e);
		}
	}
	page = left.all;
	return !page.length;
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

/** Puts entries in another window's hands: all that `from` had, or those with these keys. */
export function hand(from: string, to: string, keys?: ReadonlySet<string>) {
	try {
		const list = read();
		const those = list.filter((e) => (keys ? keys.has(e.key) : e.by === from) && e.by !== to);
		for (const e of those) e.by = to;
		if (those.length) write(list);
	} catch {
		// No room for the name of the window. They are taken over once more, at worst.
	}
}

/** The lock a window holds while it has edits in its hands. */
export const lockOf = (id: string) => `preston-window/${id}`;

export const LEFT = 'preston.left';
/** Tells the other windows that this one closes with edits it has not sent. */
export function sayLeft() {
	try {
		localStorage.setItem(LEFT, String(Date.now()));
		localStorage.removeItem(LEFT);
	} catch {
		// They find out in a while.
	}
}

/** The edits kept and never cleared, one by one, as the outbox has them. */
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
