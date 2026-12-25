// How the notes on where letters went (moves.ts) stay few and small, however long a text is
// written in. Each says what whoever made the change had by then: how far each client of the
// text had come. There is a new client each time a text is opened and written in, and a note
// that named them all would grow with the age of the text. So those that have written nothing
// for a while are named once for many notes, beside them, and a note names the others.
//
// And a note goes when nobody can need it any more. It is needed by whoever typed in a line
// before they heard that it had been changed: their words then go where the line went. After
// KEPT days it is no longer there for that. Words typed in what was deleted meanwhile are then
// told of and kept in Recovered text (sync/lost.ts), as are those of any deleted line.
//
// The comments pinned to letters of the text need them too, to find where those are now. So as
// a note goes that a pin went by, another says where the pin's letter is, in one step.
//
// Notes go only along with one that is made, so that a text that is just opened stays as it
// is. Two who do it at once take the same ones away.
import * as Y from 'yjs';
import { isMove, type Letter, type Move, type Side, type Target, type Transfer } from './moves';

/** How many days a note is kept. */
export const KEPT = 21;
/** The most notes, and about the most bytes of them, that are kept past the first days. */
const MANY = 500;
const BYTES = 250_000;
const FRESH = 2;
/** And in the first days, about the most bytes. */
const BYTES_FRESH = 1_000_000;
/** The last few stay up to that much, as somebody may be typing in what they moved, and the very last. */
const LAST = 10;
/** Of notes from before they had a date, about how many bytes: the last ones. */
const UNDATED = 50_000;
/** So many go at once, or so many bytes, or none. */
const BATCH = 16;
const BATCH_BYTES = 100_000;
/** How many clients a note names before the quiet ones are named apart: those of so many notes ago. */
const CLIENTS = 20;
const QUIET = 40;
const FEW_NOTES = 150;

/** What somebody had by the time of a change. */
export interface Written {
	/** How far a client had come. */
	get(client: number): number;
	every(is: (clock: number, client: number) => boolean): boolean;
}
export const writtenOf = (all: ReadonlyMap<number, number>): Written => ({
	get: (client) => all.get(client) ?? 0,
	every: (is) => [...all].every(([client, clock]) => is(clock, client))
});

interface Base {
	at: number;
	all: ReadonlyMap<number, number>;
	total: number;
}
type Stored = { at: number; all: Uint8Array };

const today = () => Math.floor(Date.now() / 86_400_000);
const sum = (all: Iterable<[number, number]>) => {
	let n = 0;
	for (const [, clock] of all) n += clock;
	return n;
};

/** Which clients had come how far, said once for many notes. Older versions know nothing of it. */
const basesOf = (doc: Y.Doc) => doc.getMap<Stored>('moves:seen');
const read = new WeakMap<object, Base | null>();
function baseOf(stored: Stored | undefined): Base | null {
	if (!stored || typeof stored !== 'object') return null;
	let base = read.get(stored);
	if (base === undefined) {
		try {
			const all = Y.decodeStateVector(stored.all);
			base = { at: Number(stored.at) || 0, all, total: sum(all) };
		} catch {
			base = null;
		}
		read.set(stored, base);
	}
	return base;
}

interface Seen extends Written {
	/** All that had been written by then: more for a change that had seen another. */
	total: number;
}
const known = new WeakMap<Move, Seen>();
/** What whoever made a change had by then. */
export function seenBy(doc: Y.Doc, move: Move): Seen {
	const had = known.get(move);
	if (had) return had;
	const own = new Map(move.seen);
	const isShort = typeof move.base === 'string';
	const base = isShort ? baseOf(basesOf(doc).get(move.base!)) : null;
	let total = sum(own);
	if (base) for (const [client, clock] of base.all) if (!own.has(client)) total += clock;
	const seen: Seen = {
		total,
		// With what it goes by gone, a client that it does not name is one that had long been quiet.
		get: (client) =>
			own.get(client) ?? (base ? (base.all.get(client) ?? 0) : isShort ? Infinity : 0),
		every: (is) => {
			for (const [client, clock] of own) if (!is(clock, client)) return false;
			if (base)
				for (const [client, clock] of base.all)
					if (!own.has(client) && !is(clock, client)) return false;
			return true;
		}
	};
	// It may be on its way still.
	if (base || !isShort) known.set(move, seen);
	return seen;
}

/** What a note made now says of what is written: those named here, and by which base the others. */
export function saySeen(doc: Y.Doc, moves: Y.Map<Move>): Pick<Move, 'at' | 'base' | 'seen'> {
	const now = Y.decodeStateVector(Y.encodeStateVector(doc));
	const at = today();
	if (now.size <= CLIENTS) return { at, seen: [...now] };
	const bases = basesOf(doc);
	const besides = (all: ReadonlyMap<number, number>) => {
		for (const [client, clock] of all) if ((now.get(client) ?? 0) < clock) return null;
		return [...now].filter(([client, clock]) => all.get(client) !== clock);
	};
	let best: { base: string; seen: [number, number][] } | null = null;
	bases.forEach((stored, key) => {
		const base = baseOf(stored);
		const seen = base && besides(base.all);
		if (seen && seen.length < (best?.seen.length ?? now.size)) best = { base: key, seen };
	});
	best = best as { base: string; seen: [number, number][] } | null;
	if (best && best.seen.length <= CLIENTS) return { at, ...best };

	const all = inOrder(doc, moves);
	const then = all.length >= QUIET ? all[all.length - QUIET] : now.size > FEW_NOTES ? all[0] : null;
	const quiet = new Map([...now].filter(([client, clock]) => then?.seen.get(client) === clock));
	const seen = [...now].filter(([client]) => !quiet.has(client));
	if (seen.length * 4 < (best?.seen.length ?? now.size) * 3) {
		const base = `${doc.clientID}:${Y.getState(doc.store, doc.clientID)}`;
		bases.set(base, { at, all: Y.encodeStateVector(quiet) });
		return { at, base, seen };
	}
	return best ? { at, ...best } : { at, seen: [...now] };
}

interface Noted {
	key: string;
	move: Move;
	seen: Seen;
}
/** The notes, the oldest first. */
function inOrder(doc: Y.Doc, moves: Y.Map<Move>): Noted[] {
	const all: Noted[] = [];
	moves.forEach((move, key) => {
		if (Array.isArray(move?.seen) && move.seen.every(Array.isArray))
			all.push({ key, move, seen: seenBy(doc, move) });
	});
	return all.sort((a, b) => a.seen.total - b.seen.total);
}

const bytesOf = ({ seen, transfers }: Move) =>
	150 + seen.length * 14 + (transfers?.length ?? 0) * 110;

const pinned = new WeakMap<Y.Doc, () => readonly string[] | null>();
/**
 * Says how to ask what is pinned to a text's letters: two of Yjs's positions each, as JSON, or
 * null while that is not known. Until this is said of a text, no note of it goes.
 */
export const pinnedBy = (doc: Y.Doc, ask: () => readonly string[] | null) => pinned.set(doc, ask);

interface Spot {
	at: Letter;
	/** A side of a line and no letter. */
	side?: Side;
	assoc: number;
}
function spotsOf(anchor: string): Spot[] {
	try {
		return (JSON.parse(anchor) as unknown[]).flatMap((json) => {
			const { item, type, assoc } = Y.createRelativePositionFromJSON(json);
			const at = item ?? type;
			if (!at) return [];
			const { client, clock } = at;
			return [
				{ at: { client, clock }, assoc, side: item ? undefined : assoc < 0 ? 'start' : 'end' }
			];
		});
	} catch {
		// Not a pin that can be read: it goes by its words.
		return [];
	}
}
/** What moved letters of each client. */
type Moved = Map<number, (Noted & { transfer: Transfer })[]>;
/** Where notes take a pinned place, one after another. */
function wayOf(all: Moved, most: number, spot: Spot): { from: Spot; to: Target; key: string }[] {
	const way: { from: Spot; to: Target; key: string }[] = [];
	for (let from = spot; way.length <= most;) {
		const { at, side } = from;
		const found = (all.get(at.client) ?? []).filter(
			({ transfer: { source: s } }) =>
				s.boundary === side && s.clock <= at.clock && at.clock < s.clock + s.length
		);
		const last = found.filter(
			({ move }) => !found.some((x) => x.move !== move && x.seen.get(move.client) > move.clock)
		);
		const [to, ...others] = last.map(({ transfer: { source, target } }) =>
			target && !side ? { ...target, clock: target.clock + at.clock - source.clock } : target
		);
		// Two who moved it apart: then it goes by its words, as it did. But two who took the
		// same notes away at once have both said where it is.
		if (!to || others.some((x) => x?.client !== to.client || x.clock !== to.clock)) break;
		way.push({ from, to, key: last[0].key });
		from = {
			at: { client: to.client, clock: to.clock },
			side: to.boundary,
			assoc: to.assoc ?? from.assoc
		};
	}
	return way;
}
/** Where the pins are now that went by notes that are to go. */
function inOneStep(all: Noted[], gone: ReadonlySet<string>, pins: readonly string[]): Transfer[] {
	const steps = new Map<string, Transfer>();
	const moved: Moved = new Map();
	for (const noted of pins.length ? all : [])
		if (isMove(noted.move))
			for (const transfer of noted.move.transfers) {
				const { client } = transfer.source;
				const had = moved.get(client);
				if (had) had.push({ ...noted, transfer });
				else moved.set(client, [{ ...noted, transfer }]);
			}
	for (const spot of pins.flatMap(spotsOf)) {
		const way = wayOf(moved, all.length, spot);
		const first = way.find(({ key }) => gone.has(key));
		if (!first) continue;
		const { at, side } = first.from;
		const source = { ...at, length: 1, ...(side ? { boundary: side } : {}) };
		steps.set(`${at.client}:${at.clock}:${side}`, { source, target: way.at(-1)!.to });
	}
	return [...steps.values()];
}

/** Takes the notes away that nobody can need any more. */
export function tidy(doc: Y.Doc, moves: Y.Map<Move>) {
	const pins = pinned.get(doc)?.();
	if (!pins) return;
	const now = today();
	const gone = new Set<string>();
	const stay = new Set<string>();
	let [bytes, undated, large] = [0, 0, 0];
	const all = inOrder(doc, moves);
	for (const [many, { key, move }] of [...all].reverse().entries()) {
		const size = bytesOf(move);
		bytes += size;
		// A clock that is ahead says nothing.
		const isDated = typeof move.at === 'number' && move.at <= now + 1;
		let isOld: boolean;
		if (isDated) {
			const age = now - move.at!;
			isOld =
				age > KEPT || bytes > BYTES_FRESH || (age >= FRESH && (many >= MANY || bytes > BYTES));
		} else {
			undated += size;
			isOld = undated > UNDATED;
		}
		if (isOld && (many >= LAST || (many > 0 && bytes > BYTES_FRESH))) {
			gone.add(key);
			large += size;
		} else if (move.base) stay.add(move.base);
	}
	if (gone.size < BATCH && large < BATCH_BYTES) return;
	const transfers = inOneStep(all, gone, pins);
	for (const key of gone) moves.delete(key);
	const bases = basesOf(doc);
	const old: string[] = [];
	// One that somebody who is away may go by yet stays as long as their note would.
	bases.forEach((stored, key) => {
		const base = baseOf(stored);
		if (!stay.has(key) && (!base || now - base.at > KEPT)) old.push(key);
	});
	for (const key of old) bases.delete(key);
	if (!transfers.length) return;
	const { clientID: client } = doc;
	const said = saySeen(doc, moves);
	const clock = Y.getState(doc.store, client);
	moves.set(`${client}:${clock}`, { version: 1, client, clock, ...said, transfers });
}
