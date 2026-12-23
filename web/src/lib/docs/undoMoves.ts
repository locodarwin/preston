// Which letters are one and the same, for undo. The editor does not move a line it makes a
// list or cuts in two: it writes its words again elsewhere and deletes the old ones.
import * as Y from 'yjs';

export type Step = Y.UndoManager['undoStack'][number];
export type Ranges = Map<number, { clock: number; len: number }[]>;

export const holderOf = (item: Y.Item): Y.Item | null =>
	(item.parent as Y.AbstractType<unknown> | null)?._item ?? null;

/** Where the editor writes down which letter went where when it makes blocks anew. */
const movesOf = (frag: Y.XmlFragment) =>
	frag.doc!.getMap<Move>(
		`__tiptap_position_migrations:${frag._item ? `item:${frag._item.id.client}:${frag._item.id.clock}` : `root:${Y.findRootTypeKey(frag)}`}`
	);
/** A change that wrote letters again elsewhere, and what had been written by its end. */
interface Move {
	seen: [client: number, clock: number][];
	transfers: Transfer[];
}
export interface Letter {
	client: number;
	clock: number;
}
interface Transfer {
	source: Letter & { length: number; boundary?: string };
	target: (Letter & { boundary?: string }) | null;
}

export const isText = (item: Y.Item) => item.content instanceof Y.ContentString;
const ALONE = new Set(['image', 'drawingEmbed', 'hardBreak', 'horizontalRule']);
/** Whether an item is letters, or a picture or line, which are looked after like one. */
export const isShown = (item: Y.Item) =>
	isText(item) ||
	(item.content instanceof Y.ContentType &&
		item.content.type instanceof Y.XmlElement &&
		ALONE.has(item.content.type.nodeName));

/**
 * Tells which letters are one and the same. A block made into a list item, or a line cut
 * in two, is not moved: its letters are written again and the old ones deleted.
 */
export class Copies {
	#up = new Map<number, number>();
	#clients = new Map<number, number>();
	#from = new Map<number, number[]>();
	#ages = new Map<number, number>();
	/** For a letter moved, what had been written when it was: how far each client had come. */
	#when = new Map<number, Map<number, number>[]>();
	constructor(frag: Y.XmlFragment, lost: Map<Y.Item, Y.ID>) {
		const move = (from: Letter, to: Letter | null, length: number, seen: Map<number, number>) => {
			for (let i = 0, key = this.#key(from); i < length; i++) {
				const all = this.#when.get(key + i);
				if (all) all.push(seen);
				else this.#when.set(key + i, [seen]);
			}
			if (to) this.#join(from, to, length);
		};
		movesOf(frag).forEach(({ transfers, seen }) => {
			const written = new Map(seen);
			for (const { source, target } of transfers)
				if (!source.boundary) move(source, target, source.length, written);
		});
		for (const x of unnoted.get(frag) ?? []) move(x.from, x.to, x.length, x.seen);
		for (const structs of frag.doc!.store.clients.values())
			for (const item of structs)
				if (item instanceof Y.Item && item.redone && isShown(item))
					this.#join(item.id, item.redone, item.length);
		for (const [item, redone] of lost) this.#join(item.id, redone, item.length);
	}
	#key({ client, clock }: Letter): number {
		let n = this.#clients.get(client);
		if (n === undefined) this.#clients.set(client, (n = this.#clients.size));
		return n * 2 ** 32 + clock;
	}
	#top(key: number): number {
		let top = key;
		for (let up = this.#up.get(top); up !== undefined; up = this.#up.get(top)) top = up;
		for (let at = key; at !== top;) {
			const up = this.#up.get(at)!;
			this.#up.set(at, top);
			at = up;
		}
		return top;
	}
	#join(a: Letter, b: Letter, length: number) {
		const [from, to] = [this.#key(a), this.#key(b)];
		for (let i = 0; i < length; i++) {
			const sources = this.#from.get(to + i);
			if (sources) sources.push(from + i);
			else this.#from.set(to + i, [from + i]);
			const [x, y] = [this.#top(from + i), this.#top(to + i)];
			if (x !== y) this.#up.set(x, y);
		}
	}
	/** Whether a letter had already gone elsewhere when another was typed where it had been. */
	leftBefore(letter: Letter, other: Letter): boolean {
		const all = this.#when.get(this.#key(letter));
		return !!all?.some((written) => (written.get(other.client) ?? 0) <= other.clock);
	}
	/** How many times over a letter is a copy: what was typed is none. */
	age(letter: Letter): number {
		const count = (key: number, deep: number): number => {
			const known = this.#ages.get(key);
			if (known !== undefined) return known;
			this.#ages.set(key, 0);
			let age = 0;
			if (deep < 500)
				for (const from of this.#from.get(key) ?? [])
					age = Math.max(age, count(from, deep + 1) + 1);
			this.#ages.set(key, age);
			return age;
		};
		return count(this.#key(letter), 0);
	}
	/** One name for a letter and all its copies. */
	of(client: number, clock: number): number {
		return this.#top(this.#key({ client, clock }));
	}
}

/** Letters written again elsewhere that the editor took for deleted: see `noteMoves`. */
interface Unnoted {
	from: Letter;
	to: Letter;
	length: number;
	seen: Map<number, number>;
}
const unnoted = new WeakMap<Y.XmlFragment, Unnoted[]>();
/**
 * The editor does not always write down where letters went: a line joined to one in a quote
 * is noted as gone, though its words are at the end of that one now. So what one change
 * deleted and wrote again is looked for as it is made, while it is still known what it was.
 */
export function noteMoves(frag: Y.XmlFragment, tr: Y.Transaction) {
	const had = (client: number) => tr.beforeState.get(client) ?? 0;
	const known = new Set<string>();
	const moves = movesOf(frag);
	for (const key of tr.changed.get(moves as never) ?? [])
		for (const { source, target } of (key !== null && moves.get(key)?.transfers) || [])
			if (target && !source.boundary)
				for (let i = 0; i < source.length; i++) {
					known.add(`${source.client}:${source.clock + i}`);
					known.add(`${target.client}:${target.clock + i}`);
				}
	interface Run extends Letter {
		text: string;
	}
	const runsOf = ({ id, content }: Y.Item): Run[] => {
		const out: Run[] = [];
		let run: Run | null = null;
		for (const [i, c] of (content as Y.ContentString).str.split('').entries()) {
			if (known.has(`${id.client}:${id.clock + i}`)) run = null;
			else if (run) run.text += c;
			else out.push((run = { client: id.client, clock: id.clock + i, text: c }));
		}
		return out;
	};
	const gone: Run[] = [];
	Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
		if (item instanceof Y.Item && isText(item) && item.id.clock < had(item.id.client))
			gone.push(...runsOf(item));
	});
	if (!gone.length) return;
	const made: Run[] = [];
	for (const [client, end] of tr.afterState) {
		const structs = frag.doc!.store.clients.get(client);
		if (!structs || had(client) >= end) continue;
		for (let i = Y.findIndexSS(structs, had(client)); i < structs.length; i++) {
			const item = structs[i];
			if (item instanceof Y.Item && !item.deleted && isText(item)) made.push(...runsOf(item));
		}
	}
	const all = unnoted.get(frag) ?? [];
	// The longest first: one letter may be like another by chance.
	for (const from of gone.sort((a, b) => b.text.length - a.text.length)) {
		const to = made.find((x) =>
			from.text.length > 1 ? x.text.includes(from.text) : x.text === from.text
		);
		if (!to) continue;
		const at = to.text.indexOf(from.text);
		const { length } = from.text;
		const { client, clock } = to;
		all.push({ from, to: { client, clock: clock + at }, length, seen: new Map(tr.afterState) });
		made.splice(
			made.indexOf(to),
			1,
			...[
				{ client, clock, text: to.text.slice(0, at) },
				{ client, clock: clock + at + length, text: to.text.slice(at + length) }
			].filter((x) => x.text)
		);
	}
	unnoted.set(frag, all);
}
