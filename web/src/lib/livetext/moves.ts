// Where letters went. Yjs can't move anything: a line made a heading, cut in two or put in
// a list has its words written again elsewhere and the old ones deleted. So each change
// that does that notes, in the document itself, which letter is which: then a cursor, a
// comment, undo, and what somebody else was typing among them (follow.ts) can go along.
// The notes are kept where the editor's binding (y-tiptap) looks for them, and as it writes
// them.
import type { Node as PNode } from '@tiptap/pm/model';
import type { Mapping } from '@tiptap/pm/transform';
import * as Y from 'yjs';
import { saySeen, seenBy, tidy } from './kept';
import { hunks } from './ytext';

export interface Letter {
	client: number;
	clock: number;
}
export type Side = 'start' | 'end';
export interface Target extends Letter {
	/** The text it is in now. */
	type: Letter | null;
	tname?: string;
	assoc?: number;
	boundary?: Side;
}
export interface Transfer {
	source: Letter & { length: number; boundary?: Side };
	/** Null for a letter that the binding took for deleted. */
	target: Target | null;
}
/** What one change moved, and all that had been written by its end (kept.ts). */
export interface Move extends Letter {
	version: 1;
	seen: [client: number, clock: number][];
	/** What names the clients that `seen` does not, which had written nothing for a while. */
	base?: string;
	/** The day it was made, counted from 1970. */
	at?: number;
	transfers: Transfer[];
	/** Every letter in it was there until this change took it away. */
	live?: true;
	/** It wrote nothing again: its letters were there twice, and it names those that stay. */
	twins?: true;
	/** Moved after another change, which was moved after another: how many (follow.ts). */
	turn?: number;
}

/** Where the notes of a live text are kept. */
export const movesOf = (frag: Y.XmlFragment): Y.Map<Move> =>
	frag.doc!.getMap(
		`__tiptap_position_migrations:${frag._item ? `item:${frag._item.id.client}:${frag._item.id.clock}` : `root:${Y.findRootTypeKey(frag)}`}`
	);

const isPlace = (x: unknown): x is Letter =>
	[(x as Letter)?.client, (x as Letter)?.clock].every((n) => Number.isSafeInteger(n) && n >= 0);
const isTransfer = ({ source, target }: Transfer) =>
	isPlace(source) && Number.isSafeInteger(source.length) && (!target || isPlace(target));
/** Whether a note can be read. A damaged one, or one from elsewhere, may say anything. */
export const isMove = (move: unknown): move is Move => {
	const { transfers, seen } = (move ?? {}) as Partial<Move>;
	return (
		Array.isArray(transfers) &&
		Array.isArray(seen) &&
		seen.every((x) => Array.isArray(x)) &&
		transfers.every((x) => !!x && isTransfer(x))
	);
};

/** Whether whoever made a change had this letter by then. */
export const hasSeen = (doc: Y.Doc, move: Move, { client, clock }: Letter) =>
	seenBy(doc, move).get(client) > clock;

interface Noted {
	from: Letter;
	length: number;
	to: Letter | null;
	move: Move;
}
/** Notes by where a stretch of letters begins, to find those that hold a letter. */
class Ranges {
	#all: { clock: number; end: number; far: number; noted: Noted }[] = [];
	#sorted = true;
	add(clock: number, length: number, noted: Noted) {
		this.#all.push({ clock, end: clock + length, far: 0, noted });
		this.#sorted = false;
	}
	at(clock: number): Noted[] {
		const all = this.#all;
		if (!this.#sorted) {
			all.sort((a, b) => a.clock - b.clock);
			let far = 0;
			for (const x of all) x.far = far = Math.max(far, x.end);
			this.#sorted = true;
		}
		let [low, high] = [0, all.length];
		while (low < high) {
			const mid = (low + high) >> 1;
			if (all[mid].clock <= clock) low = mid + 1;
			else high = mid;
		}
		const out: Noted[] = [];
		for (let i = low - 1; i >= 0 && all[i].far > clock; i--)
			if (all[i].end > clock) out.push(all[i].noted);
		return out;
	}
}

const same = (a: Letter, b: Letter) => a.client === b.client && a.clock === b.clock;
const keyOf = ({ client, clock }: Letter) => `${client}:${clock}`;
/** The same first one on every device, of changes made apart. */
export const isFirst = (a: Move, b: Move) =>
	!a.twins !== !b.twins
		? !!a.twins
		: a.client === b.client
			? a.clock < b.clock
			: a.client < b.client;

/** The notes of one live text, to be looked up by letter. */
export class Moves {
	#store: Y.Map<Move>;
	#doc: Y.Doc;
	#read = new Set<string>();
	#all: Move[] = [];
	/** Of all there are, those left out as well. */
	#sources = new Map<number, Ranges>();
	#from = new Map<number, Ranges>();
	#to = new Map<number, Ranges>();
	#edges = new Map<string, Noted[]>();
	private constructor(frag: Y.XmlFragment) {
		this.#store = movesOf(frag);
		this.#doc = frag.doc!;
	}
	static #of = new WeakMap<Y.XmlFragment, Moves>();
	static of(frag: Y.XmlFragment): Moves {
		let moves = Moves.#of.get(frag);
		if (!moves) Moves.#of.set(frag, (moves = new Moves(frag)));
		moves.read();
		return moves;
	}
	/** These changes, and those that were made apart from any of them. */
	besides(some: Move[]): Move[] {
		return this.#all.filter((x) => {
			return some.some((y) => x === y || (!hasSeen(this.#doc, x, y) && !hasSeen(this.#doc, y, x)));
		});
	}
	get size() {
		return this.#store.size;
	}
	/** Takes in what has been noted since the last time, and says what. */
	read(): Move[] {
		const all: Move[] = [];
		this.#store.forEach((move, key) => {
			if (this.#read.has(key)) return;
			this.#read.add(key);
			if (!isMove(move)) return;
			all.push(move);
			for (const { source, target } of move.transfers)
				if (!source.boundary)
					this.#in(this.#sources, source.client).add(source.clock, source.length, {
						from: source,
						length: source.length,
						to: target,
						move
					});
		});
		const fresh = all.filter((move) => !this.#isRetold(move));
		for (const move of fresh) {
			this.#all.push(move);
			for (const { source, target } of move.transfers) {
				const noted = { from: source, length: source.length, to: target, move };
				if (source.boundary) {
					const edge = `${keyOf(source)}:${source.boundary}`;
					this.#edges.set(edge, [...(this.#edges.get(edge) ?? []), noted]);
					continue;
				}
				this.#in(this.#from, source.client).add(source.clock, source.length, noted);
				if (target) this.#in(this.#to, target.client).add(target.clock, source.length, noted);
			}
		}
		return fresh;
	}
	/**
	 * Whether a note tells again what others had told by then. The library's Undo, in older
	 * versions, says of every letter that ever went that it went just now: whoever writes at
	 * the same time would have whole lines follow.
	 */
	#isRetold(move: Move): boolean {
		if (move.live || move.at !== undefined) return false;
		return move.transfers.some(
			({ source }) =>
				!source.boundary &&
				this.#sources
					.get(source.client)
					?.at(source.clock)
					.some((x) => x.move !== move && hasSeen(this.#doc, move, x.move))
		);
	}
	#in(all: Map<number, Ranges>, client: number): Ranges {
		let ranges = all.get(client);
		if (!ranges) all.set(client, (ranges = new Ranges()));
		return ranges;
	}
	/** Where changes took a letter. More than one if they were made apart; a later one counts for those before. */
	next(letter: Letter): { to: Letter; move: Move }[] {
		const all = this.#from.get(letter.client)?.at(letter.clock) ?? [];
		return latest(this.#doc, all).map(({ from, to, move }) => ({
			to: { client: to.client, clock: to.clock + letter.clock - from.clock },
			move
		}));
	}
	/** What a letter was written after: itself, elsewhere. */
	before(letter: Letter): { from: Letter; move: Move }[] {
		return (this.#to.get(letter.client)?.at(letter.clock) ?? []).map(({ from, to, move }) => ({
			from: { client: from.client, clock: from.clock + letter.clock - to!.clock },
			move
		}));
	}
	/** Where a letter is now: itself, or what became of it, or null when it is deleted. */
	home(letter: Letter, seen = new Set<string>()): Letter | null {
		if (this.isThere(letter)) return letter;
		const key = keyOf(letter);
		if (seen.has(key)) return null;
		seen.add(key);
		const all = this.next(letter).sort((a, b) => (isFirst(a.move, b.move) ? -1 : 1));
		for (const { to } of all) {
			const home = this.home(to, seen);
			if (home) return home;
		}
		return null;
	}
	/** The line that took the place of another, or of its text. */
	lineHome(line: Letter): Letter | null {
		const seen = new Set<string>();
		for (let at: Letter | undefined = line; at && !seen.has(keyOf(at));) {
			seen.add(keyOf(at));
			if (this.isThere(at)) return at;
			at = latest(this.#doc, this.#edges.get(`${keyOf(at)}:start`) ?? [])[0]?.to ?? undefined;
		}
		return null;
	}
	isThere(letter: Letter): boolean {
		const item = itemAt(this.#doc, letter);
		return !!item && !item.deleted;
	}
}
/** Leaves out what a change that had seen another made anew. */
function latest(doc: Y.Doc, all: Noted[]) {
	const some = all.filter((x): x is Noted & { to: Letter } => !!x.to);
	if (some.length < 2) return some;
	return some.filter(
		(x) =>
			!some.some((y) => y.move !== x.move && hasSeen(doc, y.move, x.move) && !same(x.move, y.move))
	);
}

/** What the document keeps of a letter or a node, or null when it is no longer known what it was. */
export function itemAt(doc: Y.Doc, { client, clock }: Letter): Y.Item | null {
	if (clock >= Y.getState(doc.store, client)) return null;
	const item: unknown = Y.getItem(doc.store, Y.createID(client, clock));
	return item instanceof Y.Item ? item : null;
}

// What a line holds

/** Blocks that hold words. */
const LINES = new Set(['paragraph', 'heading', 'codeBlock', 'foldTitle']);
/** What stands among the words of a line. */
const INLINE = new Set(['hardBreak', 'image']);
export const elementOf = (item: Y.Item | null | undefined): Y.XmlElement | null =>
	item?.content instanceof Y.ContentType && item.content.type instanceof Y.XmlElement
		? item.content.type
		: null;
export const isLine = (el: Y.XmlElement) => LINES.has(el.nodeName);
export const isInline = (el: Y.XmlElement) => INLINE.has(el.nodeName);

/** A letter of a line, or a break or a picture in it. */
export interface Unit extends Letter {
	char: string | null;
	el?: Y.XmlElement;
	/** The text it is in. */
	text?: Y.XmlText;
	/** What of it is deleted now. */
	gone: boolean;
	marks: Record<string, unknown>;
}

/** All there is in a line and was, in order. `had` says which of the deleted formats still count. */
export function unitsOf(line: Y.XmlElement, had: (item: Y.Item) => boolean = () => false): Unit[] {
	const out: Unit[] = [];
	for (let item = line._start; item; item = item.right) {
		const el = elementOf(item);
		if (el) out.push({ ...idOf(item), char: null, el, gone: item.deleted, marks: {} });
		if (!(item.content instanceof Y.ContentType) || !(item.content.type instanceof Y.XmlText))
			continue;
		const text = item.content.type;
		let marks: Record<string, unknown> = {};
		for (let at = text._start; at; at = at.right) {
			const { content } = at;
			if (content instanceof Y.ContentFormat) {
				if (at.deleted && !had(at)) continue;
				marks = { ...marks, [content.key]: content.value };
				if (content.value === null) delete marks[content.key];
			} else if (at.countable)
				for (let i = 0; i < at.length; i++)
					out.push({
						client: at.id.client,
						clock: at.id.clock + i,
						char: content instanceof Y.ContentString ? content.str[i] : null,
						text,
						gone: at.deleted,
						marks
					});
			else if (content instanceof Y.ContentDeleted)
				for (let i = 0; i < at.length; i++)
					out.push({
						client: at.id.client,
						clock: at.id.clock + i,
						char: null,
						text,
						gone: true,
						marks
					});
		}
	}
	return out;
}
export const idOf = (item: Y.Item): Letter => ({ client: item.id.client, clock: item.id.clock });

/** Every line in a box, those that are deleted too, in order. */
export function linesIn(box: Y.XmlFragment, each: (line: Y.XmlElement, item: Y.Item) => void) {
	for (let item = box._start; item; item = item.right) {
		const el = elementOf(item);
		if (!el) continue;
		if (isLine(el)) each(el, item);
		else linesIn(el, each);
	}
}

// Noting

/** Writes down where letters went, as the editor's binding does. */
export function note(
	frag: Y.XmlFragment,
	all: [from: Letter, to: Target, side?: Side][],
	more: Pick<Move, 'twins' | 'turn'> = {}
) {
	if (!all.length) return;
	const doc = frag.doc!;
	const transfers: Transfer[] = [];
	for (const [from, to, boundary] of all) {
		const last = transfers.at(-1);
		const follows =
			last?.target &&
			!boundary &&
			!last.source.boundary &&
			last.source.client === from.client &&
			last.source.clock + last.source.length === from.clock &&
			last.target.client === to.client &&
			last.target.clock + last.source.length === to.clock &&
			last.target.type &&
			to.type &&
			same(last.target.type, to.type);
		if (follows) last.source.length++;
		else
			transfers.push({
				source: {
					client: from.client,
					clock: from.clock,
					length: 1,
					...(boundary ? { boundary } : {})
				},
				target: to
			});
	}
	const moves = movesOf(frag);
	tidy(doc, moves);
	const said = saySeen(doc, moves);
	// Last, as those write too, and it names the note.
	const clock = Y.getState(doc.store, doc.clientID);
	moves.set(`${doc.clientID}:${clock}`, {
		version: 1,
		client: doc.clientID,
		clock,
		...said,
		transfers,
		live: true,
		...more
	});
}
/** A piece that undo brought back, and as what. */
export interface Brought extends Letter {
	length: number;
	redone: Letter;
}
/**
 * Notes what an undo brought back, as others know nothing of that: and that what it took away for
 * it, which had been written of the same letters, is those again.
 */
export function noteUndone(frag: Y.XmlFragment, tr: Y.Transaction, brought: Brought[]) {
	const doc = frag.doc!;
	const moves = Moves.of(frag);
	const now = new Map<string, Letter>();
	const all: Parameters<typeof note>[1] = [];
	const to = (from: Letter, at: Letter) => {
		const holder = itemAt(doc, at)?.parent;
		if (!(holder instanceof Y.AbstractType)) return;
		all.push([from, { ...at, type: holder._item && idOf(holder._item) }]);
	};
	for (const { client, clock, length, redone } of brought) {
		const item = itemAt(doc, redone);
		if (!item || item.deleted) continue;
		const el = elementOf(item);
		if (item.content instanceof Y.ContentString || (el && isInline(el)))
			for (let i = 0; i < length; i++) {
				const at = { client: redone.client, clock: redone.clock + i };
				now.set(keyOf({ client, clock: clock + i }), at);
				to({ client, clock: clock + i }, at);
			}
		else if (
			el ||
			(item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlText)
		)
			for (const side of ['start', 'end'] as const)
				all.push([{ client, clock }, { ...idOf(item), type: null, boundary: side }, side]);
	}
	if (now.size)
		Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
			if (!(item instanceof Y.Item) || item.id.clock >= (tr.beforeState.get(item.id.client) ?? 0))
				return;
			for (let i = 0; i < item.length; i++) {
				const from = { client: item.id.client, clock: item.id.clock + i };
				if (now.has(keyOf(from))) continue;
				const seen = new Set<string>();
				let next = [from];
				for (let found = false; next.length && !found;) {
					const up: Letter[] = [];
					for (const at of next) {
						const there = now.get(keyOf(at));
						if (there) {
							to(from, there);
							found = true;
							break;
						}
						if (seen.has(keyOf(at))) continue;
						seen.add(keyOf(at));
						up.push(...moves.before(at).map((x) => x.from));
					}
					next = up;
				}
			}
		});
	note(frag, all);
}
/** Takes an emptied text out of a line that has more in it. What someone is typing in it goes along. */
export function dropText(frag: Y.XmlFragment, text: Y.XmlText) {
	const line = text.parent as Y.XmlElement;
	const all = line.toArray();
	const at = all.indexOf(text);
	const from = idOf(text._item!);
	const before = all[at - 1] instanceof Y.XmlText;
	const beside = before ? all[at - 1] : all[at + 1];
	const to = beside instanceof Y.XmlText ? beside : line;
	const edge = before ? 'end' : 'start';
	const target = { ...idOf(to._item!), type: null, boundary: edge } as const;
	line.delete(at);
	note(
		frag,
		(['start', 'end'] as const).map((side) => [from, target, side])
	);
}

/** One line in the place of another: where a cursor in it goes when it has no letter to be beside. */
export function lineTo(from: Y.XmlElement, to: Letter): [Letter, Target, Side][] {
	const out: [Letter, Target, Side][] = [];
	const add = (item: Y.Item) => {
		for (const side of ['start', 'end'] as const)
			out.push([idOf(item), { ...to, type: null, boundary: side }, side]);
	};
	add(from._item!);
	for (let item = from._start; item; item = item.right)
		if (item.content instanceof Y.ContentType && item.content.type instanceof Y.XmlText) add(item);
	return out;
}

interface Written {
	line: Y.XmlElement;
	units: Unit[];
}
const isSpace = (c: string | null) => c !== null && /\s/.test(c);
/** What two units have to have in common to be the same. */
const looks = (u: Unit) =>
	u.el ? `<${u.el.nodeName} ${JSON.stringify(u.el.getAttributes())}>` : u.char!;
const says = (units: Unit[]) => units.map(looks).join('');

/** Units as words and what is between them. */
function words(units: Unit[]): Unit[][] {
	const out: Unit[][] = [];
	let open = false;
	for (const u of units) {
		const inWord = !u.el && !isSpace(u.char);
		if (inWord && open) out.at(-1)!.push(u);
		else out.push([u]);
		open = inWord;
	}
	return out;
}

/** Which of the letters that went are which of those that were written, by what they say. */
function pairUp(gone: Written[], made: Written[]): [Unit, Unit][] {
	const pairs: [Unit, Unit][] = [];
	const add = (a: Unit[], b: Unit[]) => a.forEach((u, i) => pairs.push([u, b[i]]));
	// Whole lines that are the same first: they may have changed places.
	const byText = new Map<string, Written[]>();
	for (const line of made) {
		const text = says(line.units);
		byText.set(text, [...(byText.get(text) ?? []), line]);
	}
	const used = new Set<Written>();
	const left = gone.filter((line) => {
		const to = byText.get(says(line.units))?.shift();
		if (!to) return true;
		used.add(to);
		add(line.units, to.units);
		return false;
	});
	const parts = (all: Written[]) => all.flatMap(({ units }) => words(units));
	const [a, b] = [parts(left), parts(made.filter((line) => !used.has(line)))];
	const [textA, textB] = [a.map(says), b.map(says)];
	let [i, j] = [0, 0];
	const end = { fromA: a.length, toA: a.length, fromB: b.length, toB: b.length };
	for (const h of [...hunks(textA, textB), end]) {
		while (i < h.fromA) add(a[i++], b[j++]);
		// Part of a word, when that is all there is on one side: "## " typed before one goes.
		const [x, y] = [a.slice(h.fromA, h.toA).flat(), b.slice(h.fromB, h.toB).flat()];
		const most = Math.min(x.length, y.length);
		let tail = 0;
		while (tail < most && looks(x[x.length - 1 - tail]) === looks(y[y.length - 1 - tail])) tail++;
		let head = 0;
		while (head < most && looks(x[head]) === looks(y[head])) head++;
		if (most && tail === most) add(x.slice(-most), y.slice(-most));
		else if (most && head === most) add(x.slice(0, most), y.slice(0, most));
		[i, j] = [h.toA, h.toB];
	}
	return pairs;
}

/** What the editor did: the note as it was, and where each place in it is after that. */
export interface Went {
	before: PNode;
	mapping: Mapping;
}
/** Where each line of the editor begins. */
function startsOf(doc: PNode): number[] {
	const out: number[] = [];
	doc.descendants((node, pos) => {
		if (node.isTextblock) out.push(pos + 1);
		return !node.isTextblock;
	});
	return out;
}
/** Which of the letters that went are which of those that were written, by where the editor had them. */
function pairByPlace(
	{ before, mapping }: Went,
	now: PNode,
	was: Written[],
	is: Written[],
	isGone: (u: Unit) => boolean,
	isMade: (u: Unit) => boolean
): [Unit, Unit][] {
	const [from, to] = [startsOf(before), startsOf(now)];
	// A line the editor can't show as it is, somewhere: then it is told by the words.
	if (from.length !== was.length || to.length !== is.length) return [];
	const made = new Map<number, Unit>();
	is.forEach(({ units }, n) =>
		units.forEach((u, i) => {
			if (isMade(u)) made.set(to[n] + i, u);
		})
	);
	const pairs: [Unit, Unit][] = [];
	was.forEach(({ units }, n) =>
		units.forEach((u, i) => {
			if (!isGone(u)) return;
			const at = mapping.mapResult(from[n] + i, 1);
			const there = at.deletedAfter ? undefined : made.get(at.pos);
			if (there && looks(there) === looks(u)) pairs.push([u, there]);
		})
	);
	return pairs;
}

/**
 * Notes which letters a change made here took from one place and wrote again in another.
 * Called as the change ends, while it is still known what the old ones said.
 */
export function recordMoves(frag: Y.XmlFragment, tr: Y.Transaction, now?: PNode, path?: Went) {
	if (!tr.deleteSet.clients.size) return;
	const doc = frag.doc!;
	const had = (client: number) => tr.beforeState.get(client) ?? 0;
	const isOld = (l: Letter) => l.clock < had(l.client);
	// Typed over in one text, nothing went anywhere.
	const texts = new Set<unknown>();
	Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
		if (!(item instanceof Y.Item) || !isOld(item.id)) return;
		const el = elementOf(item);
		if (item.content instanceof Y.ContentString || (el && isInline(el))) texts.add(item.parent);
		else if (el && isLine(el)) texts.add(el);
	});
	if (!texts.size) return;
	let isMade = false;
	const structs = doc.store.clients.get(doc.clientID) ?? [];
	const first = had(doc.clientID);
	if (first >= Y.getState(doc.store, doc.clientID)) return;
	for (let i = Y.findIndexSS(structs, first); i < structs.length && !isMade; i++) {
		const item = structs[i];
		if (!(item instanceof Y.Item) || item.deleted) continue;
		const el = elementOf(item);
		if (item.content instanceof Y.ContentString) isMade = texts.size > 1 || !texts.has(item.parent);
		else isMade = !!el && isLine(el);
	}
	if (!isMade) return;

	const moves = Moves.of(frag);
	const isNow = Y.mergeDeleteSets([tr.deleteSet]);
	const gone: Written[] = [];
	const made: Written[] = [];
	/** Whether something in a line that was there before was taken out or put in. */
	const isTouched = (box: { _start: Y.Item | null }): boolean => {
		for (let item = box._start; item; item = item.right)
			if (item.deleted ? Y.isDeleted(isNow, item.id) : !isOld(item.id)) return true;
			else if (item.content instanceof Y.ContentType && isTouched(item.content.type)) return true;
		return false;
	};
	const known = (m: Move) => m.client === doc.clientID && !isOld(m);
	/** All the lines there were, and all there are. */
	const [was, is]: Written[][] = [[], []];
	linesIn(frag, (line, item) => {
		if (path) {
			const wasThere = isOld(item.id) && (!item.deleted || Y.isDeleted(isNow, item.id));
			const some =
				(wasThere || !item.deleted) && (item.deleted || !isOld(item.id) || isTouched(line));
			const units = some ? unitsOf(line).filter((u) => u.char !== null || u.el) : [];
			const had = (u: Unit) => isOld(u) && (!u.gone || Y.isDeleted(isNow, u as unknown as Y.ID));
			if (wasThere) was.push({ line, units: units.filter(had) });
			if (!item.deleted) is.push({ line, units: units.filter((u) => !u.gone) });
		}
		const went = isOld(item.id) && item.deleted && Y.isDeleted(isNow, item.id);
		if (!went && isOld(item.id) && !isTouched(line)) return;
		const units = unitsOf(line);
		const old = units.filter(
			(u) =>
				u.gone &&
				(u.char !== null || u.el) &&
				isOld(u) &&
				Y.isDeleted(isNow, u as unknown as Y.ID) &&
				!moves.next(u).some((x) => known(x.move))
		);
		if (old.length || went) gone.push({ line, units: old });
		const fresh = units.filter(
			(u) => !u.gone && !isOld(u) && !moves.before(u).some((x) => known(x.move))
		);
		if (fresh.length || (!item.deleted && !isOld(item.id))) made.push({ line, units: fresh });
	});
	const lineOf = new Map<Unit, Written>();
	for (const x of [...gone, ...made]) for (const u of x.units) lineOf.set(u, x);
	const byLine = (pairs: [Unit, Unit][]) => {
		const out = new Map<Written, [Unit, Unit][]>();
		for (const pair of pairs) {
			const line = lineOf.get(pair[0])!;
			const all = out.get(line);
			if (all) all.push(pair);
			else out.set(line, [pair]);
		}
		return out;
	};
	// The two walks each read the lines: a letter is known by its name.
	const byName = new Map([...lineOf.keys()].map((u) => [keyOf(u), u]));
	const isListed = (u: Unit) => byName.has(keyOf(u));
	const exact = (path && now ? pairByPlace(path, now, was, is, isListed, isListed) : []).map(
		([a, b]): [Unit, Unit] => [byName.get(keyOf(a))!, byName.get(keyOf(b))!]
	);
	const placed = new Set(exact.flat());
	const rest = (all: Written[]) =>
		all.map((x) => ({ line: x.line, units: x.units.filter((u) => !placed.has(u)) }));
	const some = (x: Written) => x.units.length > 0;
	const byPlace = byLine(exact);
	const byWord = byLine(pairUp(rest(gone).filter(some), rest(made).filter(some)));
	const all: Parameters<typeof note>[1] = [];
	const lineNow = new Map<Written, Y.XmlElement>();
	const hasLetters = (units: Unit[]) => units.filter((u) => !isSpace(u.char)).length;
	for (const from of gone) {
		const pairs = byPlace.get(from) ?? [];
		const alike = byWord.get(from) ?? [];
		const left = from.units.filter((u) => !placed.has(u));
		// Another text that has a word in common is not the same line.
		if (hasLetters(alike.map((x) => x[0])) * 2 >= hasLetters(left)) pairs.push(...alike);
		if (!pairs.length) continue;
		const place = new Map(from.units.map((u, i) => [u, i]));
		pairs.sort((a, b) => place.get(a[0])! - place.get(b[0])!);
		for (const [a, b] of pairs)
			all.push([
				{ client: a.client, clock: a.clock },
				{
					client: b.client,
					clock: b.clock,
					type: b.text ? idOf(b.text._item!) : idOf(lineOf.get(b)!.line._item!)
				}
			]);
		lineNow.set(from, lineOf.get(pairs[0][1])!.line);
	}
	// A line that went: a cursor in it goes along. An empty one is told by those around it.
	const isEmpty = (x: Written) => !x.units.length;
	const taken = new Set(lineNow.values());
	gone.forEach((from, i) => {
		if (!from.line._item!.deleted) return;
		let to = lineNow.get(from);
		if (!to && isEmpty(from) && !moves.lineHome(idOf(from.line._item!))) {
			const near = (by: 1 | -1) => {
				const next = gone[i + by] && lineNow.get(gone[i + by]);
				const at = next ? made.findIndex((x) => x.line === next) - by : -1;
				const line = made[at];
				return line && isEmpty(line) && !taken.has(line.line) ? line.line : undefined;
			};
			const free = made.filter((x) => isEmpty(x) && !taken.has(x.line));
			to = near(-1) ?? near(1) ?? (gone.length === 1 ? free[0]?.line : undefined);
			if (to) {
				lineNow.set(from, to);
				taken.add(to);
			}
		}
		if (to) all.push(...lineTo(from.line, idOf(to._item!)));
	});
	note(frag, all);
}
