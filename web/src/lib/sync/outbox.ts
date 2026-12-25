// Unsent edits made by an older version of the app. Each is kept with the
// SYNC_SCHEMA it was made under, and a newer app rewrites it into its own
// shape before sending: the edits held back by "update required" are sent
// after the reload as the server now expects them, not as they were made.
import type { Pending } from './db';
import { LISTS, SYNC_SCHEMA } from './entities';
import type { Op } from './replica.svelte';

/**
 * The most one push holds, by count and by size. The server takes 500 edits
 * and 8 MiB; a proxy in front of it may take less.
 */
export const PUSH_BATCH = 200;
export const PUSH_BYTES = 4_000_000;

const utf8 = new TextEncoder();

/**
 * As many of these edits as go in one push: the first notebook's, up to
 * PUSH_BYTES of JSON as it is sent. Always one at least, however large.
 */
export function onePush(edits: Pending[]): Pending[] {
	let size = 0;
	const end = edits.findIndex((p, i) => {
		size += utf8.encode(JSON.stringify(p.op)).length + 1;
		return i > 0 && (p.ws !== edits[0].ws || size > PUSH_BYTES);
	});
	return end < 0 ? edits : edits.slice(0, end);
}

/**
 * Whether an edit can take the place of an earlier one of the same field that was not sent:
 * if it says what it is a change to, that has to be what the other made. It is then a
 * change to what that one was (Op.was).
 */
export const goesFor = (later: Op, earlier: Op): boolean =>
	Object.entries(later.was ?? {}).every(([name, value]) => earlier.fields[name] === value);

/** Makes an edit a change to what an earlier one was, whose place it takes. */
export function goesOnFrom(later: Op, { was, own }: Pick<Op, 'was' | 'own'>) {
	later.was = was;
	if (own) later.own = own;
	else delete later.own;
}

/**
 * The same edit, of which the words are the new value and no change to what was there: a
 * server that was put back from a backup does not have what they were a change to.
 */
export function wholeWords(op: Op): Op {
	const { was, ...rest } = op;
	delete rest.own;
	const lists = Object.entries(was ?? {}).filter(([name]) => LISTS[op.entity]?.includes(name));
	return lists.length ? { ...rest, was: Object.fromEntries(lists) } : rest;
}

/** The version of edits saved before the version was kept with them. */
export const FIRST_SCHEMA = 1;

/**
 * UPGRADES[n] rewrites an op made under version n into version n + 1 (a
 * renamed field moved, a new required one filled). Raising SYNC_SCHEMA
 * means adding the step from the version before it; outbox.spec.ts fails
 * until there is one.
 */
export const UPGRADES: Record<number, (op: Op) => Op> = {};

/**
 * The op as version `to` expects it, or null when a newer app made it (in
 * another tab, say) and this one cannot know its shape.
 */
export function upgrade(
	p: Pending,
	to: number = SYNC_SCHEMA,
	steps: Record<number, (op: Op) => Op> = UPGRADES
): Op | null {
	let version = p.schema ?? FIRST_SCHEMA;
	if (version > to) return null;
	let op = p.op;
	for (; version < to; version++) {
		const step = steps[version];
		if (!step) throw new Error(`Preston cannot send edits made under sync schema ${version}.`);
		op = step(op);
	}
	return op;
}
