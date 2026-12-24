// The edits on their way into IndexedDB, kept in localStorage first.
// Writing to IndexedDB takes a moment, and a page that reloads or closes
// in that moment aborts the write: an edit that already showed (a
// delete with its Undo toast) would be gone. localStorage is written at
// once, so each edit is kept here before it shows, cleared once
// IndexedDB has it, and put into IndexedDB the next time the engine
// starts if it never got there. An edit kept twice is harmless: the
// server takes an op once by its opId, and a row keeps each field's
// newest write (merge).
//
// Each has a key of its own. Windows are processes of their own, and each
// sees what another wrote a moment later: of a list they all read, add to
// and write back, one would undo what another just did.
import type { Op, Part, Row } from './replica.svelte';

/** What each entry's key begins with. */
const EACH = 'preston.journal/';
/** Where versions before kept them all, in one list. One may be open still, beside this one. */
export const LIST = 'preston.journal';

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
	/** Puts them in the order made (next). */
	at?: number;
}

function parsed(text: string | null): unknown {
	try {
		return JSON.parse(text ?? 'null');
	} catch {
		return null;
	}
}
const areAll = <T>(list: unknown, is: (one: T) => boolean) => Array.isArray(list) && list.every(is);
/** Whether it can be used. What is damaged would stop the app each time it starts. */
const isEntry = (v: unknown): v is Entry => {
	const e = v as Entry | null;
	return (
		typeof e?.key === 'string' &&
		typeof e.ws === 'string' &&
		areAll(e.ops, (op: Op | null) => typeof op?.opId === 'string' && !!op.fields) &&
		areAll(e.rows, (row: Part | null) => typeof row?.id === 'string' && !!row.clocks)
	);
};

/** The last `at` made here, or seen. */
let latest = 0;
/**
 * The time, in millionths of a second, but always after every one before it here, and
 * after all this window has seen: a clock set back turns none around.
 */
const next = () => (latest = Math.max(Date.now() * 1000, latest + 1));
const seen = (e: Entry) => {
	if (typeof e.at === 'number' && Number.isSafeInteger(e.at)) latest = Math.max(latest, e.at);
	return e;
};

/** Those with a key of their own, oldest first. */
function own(): Entry[] {
	const all: Entry[] = [];
	try {
		for (let i = 0; i < localStorage.length; i++) {
			const name = localStorage.key(i);
			const v = name?.startsWith(EACH) ? parsed(localStorage.getItem(name)) : null;
			if (isEntry(v) && name === EACH + v.key) all.push(seen(v));
		}
	} catch {
		// storage blocked
	}
	return all.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || (a.key < b.key ? -1 : 1));
}
const write = (e: Entry) => localStorage.setItem(EACH + e.key, JSON.stringify(e));

/** Those in the list of a version before. */
function listed(): Entry[] {
	try {
		const v = parsed(localStorage.getItem(LIST));
		return Array.isArray(v) ? v.filter(isEntry) : [];
	} catch {
		return [];
	}
}
/** Writes that list again, if that is not as it was. */
function relist(change: (list: Entry[]) => Entry[] | undefined) {
	if (localStorage.getItem(LIST) === null) return;
	const list = change(listed());
	if (list?.length) localStorage.setItem(LIST, JSON.stringify(list));
	else if (list) localStorage.removeItem(LIST);
}
const without = (stays: (e: Entry) => boolean) =>
	relist((list) => {
		const rest = list.filter(stays);
		return rest.length === list.length && list.length ? undefined : rest;
	});

const read = () => [...listed(), ...own()];

/** Those there was no room for: they are in this page, and nowhere else. */
let page: Entry[] = [];

/**
 * Keeps an edit until IndexedDB has it. False when it could not be kept
 * (storage full or blocked): it is then only in this page, until there is room (again).
 */
export function keep(entry: Entry): boolean {
	entry.at = next();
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
			write(e);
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
		localStorage.removeItem(EACH + key);
		without((e) => e.key !== key);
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
	const isOne = (e: Entry) => (keys ? keys.has(e.key) : e.by === from) && e.by !== to;
	// No room for the name of the window: they are taken over once more, at worst.
	const orNot = (change: () => void) => {
		try {
			change();
		} catch {
			// as it was
		}
	};
	for (const e of own()) if (isOne(e)) orNot(() => write({ ...e, by: to }));
	orNot(() =>
		relist((list) =>
			list.some(isOne) ? list.map((e) => (isOne(e) ? { ...e, by: to } : e)) : undefined
		)
	);
}

/** What another window just put in the journal, from the `storage` event that tells of it. */
export function heard(name: string | null, value: string): Entry[] {
	if (name === LIST) return listed();
	const e = name?.startsWith(EACH) ? parsed(value) : null;
	return isEntry(e) ? [seen(e)] : [];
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
	forget(stays);
}

/** Forgets every edit kept: signing out. */
export function clear() {
	page = [];
	forget(() => false);
}

function forget(stays: (e: Entry) => boolean) {
	try {
		for (const e of own()) if (!stays(e)) localStorage.removeItem(EACH + e.key);
		without(stays);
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
