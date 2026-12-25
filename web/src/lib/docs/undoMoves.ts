// Which letters are one and the same, for undo. The editor does not move a line it makes a
// list or cuts in two: it writes its words again elsewhere and deletes the old ones.
import * as Y from 'yjs';
import { seenBy, writtenOf, type Written } from '../livetext/kept';
import { isMove } from '../livetext/moves';
import { cutOf } from './letters';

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
const notedAt = (moves: Y.Map<Move>, key: string): Transfer[] => {
	const move: unknown = moves.get(key);
	return isMove(move) ? move.transfers : [];
};
/** How many letters a note is about: never more than there are. */
const lengthOf = (store: Y.Doc['store'], { client, clock, length }: Transfer['source']) =>
	Math.min(length, Y.getState(store, client) - clock);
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
	#when = new Map<number, Written[]>();
	/** What was put in the place of a letter that was replaced. */
	#instead = new Map<number, number>();
	/** Letters that seem to be the same, as somebody else took them out and put them back. */
	#alike = new Map<number, number>();
	constructor(frag: Y.XmlFragment, lost: Map<Y.Item, Y.ID>) {
		const move = (from: Letter, to: Letter | null, length: number, seen: Written) => {
			for (let i = 0, key = this.#key(from); i < length; i++) {
				const all = this.#when.get(key + i);
				if (all) all.push(seen);
				else this.#when.set(key + i, [seen]);
			}
			if (to) this.#join(from, to, length);
		};
		const { store } = frag.doc!;
		movesOf(frag).forEach((noted) => {
			if (!isMove(noted)) return;
			const written = seenBy(frag.doc!, noted);
			for (const { source, target } of noted.transfers)
				if (!source.boundary) move(source, target, lengthOf(store, source), written);
		});
		for (const x of unnoted.get(frag) ?? []) move(x.from, x.to, x.length, x.seen);
		for (const structs of frag.doc!.store.clients.values())
			for (const item of structs)
				if (item instanceof Y.Item && item.redone && isShown(item))
					this.#join(item.id, item.redone, item.length);
		for (const [item, redone] of lost) this.#join(item.id, redone, item.length);
		for (const x of brought.get(frag) ?? []) this.#join(x.from, x.to, x.length);
		for (const { from, to, length } of replaced.get(frag) ?? [])
			for (let i = 0; i < length; i++)
				this.#instead.set(this.of(from.client, from.clock + i), this.of(to.client, to.clock));
		for (const { from, to } of alike.get(frag) ?? [])
			this.#alike.set(this.of(from.client, from.clock), this.of(to.client, to.clock));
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
		return !!all?.some((written) => written.get(other.client) <= other.clock);
	}
	/** Whether a letter had already gone elsewhere when that much had been written. */
	leftBy(letter: Letter, then: ReadonlyMap<number, number>): boolean {
		const all = this.#when.get(this.#key(letter));
		return !!all?.some((written) =>
			written.every((clock, client) => clock <= (then.get(client) ?? 0))
		);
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
	/** The names of what was put in the place of a letter, and in the place of that. */
	instead = (name: number) => along(this.#instead, name);
	/** The names of what came after a letter was gone and seems to be it. */
	alike = (name: number) => along(this.#alike, name);
	/** Whether any letter seems to have been taken out and put back by somebody else. */
	get someAlike(): boolean {
		return this.#alike.size > 0;
	}
	/** One name for a letter and all its copies. */
	of(client: number, clock: number): number {
		return this.#top(this.#key({ client, clock }));
	}
}

function along(next: ReadonlyMap<number, number>, name: number): number[] {
	const out: number[] = [];
	for (let at = next.get(name); at !== undefined && !out.includes(at); at = next.get(at))
		out.push(at);
	return out;
}

/** A line's letters as they stood before a change took some of them away. */
export type Stood = (Letter & { length: number })[];
export function stoodBefore(tr: Y.Transaction): Stood[] {
	const isNew = ({ id }: Y.Item) => id.clock >= (tr.beforeState.get(id.client) ?? 0);
	const texts = new Set<Y.AbstractType<unknown>>();
	Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
		if (item instanceof Y.Item && isText(item) && !isNew(item))
			texts.add(item.parent as Y.AbstractType<unknown>);
	});
	return [...texts].map((text) => {
		const out: Stood = [];
		for (let item = text._start; item; item = item.right)
			if (isText(item) && !isNew(item) && (!item.deleted || Y.isDeleted(tr.deleteSet, item.id)))
				out.push({ ...item.id, length: item.length });
		return out;
	});
}

/** Letters written again elsewhere that the editor took for deleted: see `noteMoves`. */
interface Unseen {
	from: Letter;
	to: Letter;
	length: number;
}
interface Unnoted extends Unseen {
	seen: Written;
}
const unnoted = new WeakMap<Y.XmlFragment, Unnoted[]>();
/**
 * What undo brought back, and as what. Yjs notes it on the letters themselves, which it no
 * longer keeps once they are deleted and the step they were in is off the list.
 */
const brought = new WeakMap<Y.XmlFragment, Unseen[]>();
export function noteBrought(frag: Y.XmlFragment, items: readonly Y.Item[]) {
	const all = brought.get(frag) ?? [];
	for (const { id, redone, length } of items.filter(isShown))
		if (redone) all.push({ from: id, to: redone, length });
	brought.set(frag, all);
}
/** Words somebody put others in the place of: letters, and the first of those put there. */
const replaced = new WeakMap<Y.XmlFragment, Unseen[]>();
interface Run extends Letter {
	text: string;
	/** Left as it was by the change. */
	stayed: boolean;
}

/**
 * Words somebody else took out, for they may come back: by an undo of theirs, or pasted
 * elsewhere. Those come as new letters, and nothing sent with them says what they are. That
 * they are the same is a guess: good for telling where something stood, and for leaving away
 * a word that another was put in the place of, and never for taking anything.
 */
interface Absent {
	text: string;
	letters: Letter[];
	/** The letters it was between. */
	by: [string, string];
}
/** Letters that came, and those that had gone that they are like. */
const alike = new WeakMap<Y.XmlFragment, Unseen[]>();
const absent = new WeakMap<Y.XmlFragment, Absent[]>();
const REMEMBERED = 200;
interface Word {
	text: string;
	from: number;
	to: number;
	/** The first letter of one that was left as it was. */
	stayed: string;
}
/** Lines as they were or are, letter by letter and word by word. */
class Lines {
	#runs: Run[] = [];
	#starts: number[] = [];
	#cuts: number[] = [0];
	text = '';
	/** A line begins or ends here. */
	cut() {
		if (this.#cuts.at(-1) !== this.text.length) this.#cuts.push(this.text.length);
	}
	add(run: Run) {
		this.#runs.push(run);
		this.#starts.push(this.text.length);
		for (const c of run.text) {
			const isGap = !c.trim();
			if (isGap) this.cut();
			this.text += c;
			if (isGap) this.cut();
		}
	}
	/** Its words, and each gap between two as one. */
	words(): Word[] {
		const out: Word[] = [];
		let [k, at] = [0, 0];
		for (let i = 1; i < this.#cuts.length; i++) {
			const [from, to] = [this.#cuts[i - 1], this.#cuts[i]];
			while (at + this.#runs[k].text.length <= from) at += this.#runs[k++].text.length;
			const { client, clock, stayed } = this.#runs[k];
			const first = stayed ? `${client}:${clock + from - at}` : '';
			out.push({ text: this.text.slice(from, to), from, to, stayed: first });
		}
		return out;
	}
	/** What stands before one place and after another: a letter that is no space. */
	beside(from: number, to: number): [string, string] {
		const at = (i: number) => {
			const [x] = i >= 0 && i < this.text.length ? this.between(i, i + 1) : [];
			return x ? `${x.client}:${x.clock}` : '';
		};
		while (from > 0 && !this.text[from - 1].trim()) from--;
		while (to < this.text.length && !this.text[to].trim()) to++;
		return [at(from - 1), at(to)];
	}
	/** The letters from one place to another, in the pieces they are in. */
	between(from: number, to: number): Run[] {
		const out: Run[] = [];
		// The last run that begins at or before it.
		let [k, end] = [0, this.#runs.length];
		while (k + 1 < end) {
			const middle = (k + end) >> 1;
			if (this.#starts[middle] <= from) k = middle;
			else end = middle;
		}
		for (; k < this.#runs.length && this.#starts[k] < to; k++) {
			const { client, clock, text, stayed } = this.#runs[k];
			const at = this.#starts[k];
			const [start, end] = [Math.max(from, at), Math.min(to, at + text.length)];
			if (start < end)
				out.push({
					client,
					clock: clock + start - at,
					text: text.slice(start - at, end - at),
					stayed
				});
		}
		return out;
	}
}
const lettersOf = ({ client, clock, text }: Run): Letter[] =>
	Array.from({ length: text.length }, (_, i) => ({ client, clock: clock + i }));
/** So many words against as many others would take too long to look through. */
const MANY = 400_000;

/**
 * The editor does not always write down where letters went: a line joined to one in a quote
 * is noted as gone, though its words are at the end of that one now; and the Markdown view writes a
 * line again by whole words. So what one change deleted and wrote again is looked for as it
 * is made, while it is still known what it was, and what it put in the place of what.
 */
export function noteMoves(frag: Y.XmlFragment, tr: Y.Transaction, isOwn: boolean) {
	const had = (client: number) => tr.beforeState.get(client) ?? 0;
	const isNew = ({ id }: Y.Item) => id.clock >= had(id.client);
	let some = false;
	Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
		some ||= item instanceof Y.Item && isText(item) && !isNew(item);
	});
	if (!some && (isOwn || !absent.get(frag)?.length)) return;
	const known = new Set<string>();
	const moves = movesOf(frag);
	for (const key of tr.changed.get(moves as never) ?? [])
		for (const { source, target } of (key !== null && notedAt(moves, key)) || [])
			if (target && !source.boundary)
				for (let i = 0, n = lengthOf(tr.doc.store, source); i < n; i++) {
					known.add(`${source.client}:${source.clock + i}`);
					known.add(`${target.client}:${target.clock + i}`);
				}
	const [before, after] = [new Lines(), new Lines()];
	const goes = (item: Y.Item) => !isNew(item) && Y.isDeleted(tr.deleteSet, item.id);
	const walk = (first: Y.Item | null) => {
		for (let item = first; item; item = item.right) {
			if (item.deleted && !goes(item)) continue;
			if (isText(item)) {
				const text = (item.content as Y.ContentString).str;
				const run = { ...item.id, text, stayed: !item.deleted && !isNew(item) };
				if (!item.deleted) after.add(run);
				if (!isNew(item)) before.add(run);
			} else if (item.content instanceof Y.ContentType) {
				const { type } = item.content;
				const isTop = item.parent === frag;
				if (isTop && !item.deleted && !isNew(item) && !tr.changedParentTypes.has(type as never))
					continue;
				before.cut();
				after.cut();
				walk(type._start);
				before.cut();
				after.cut();
			}
		}
	};
	walk(frag._start);

	const all = unnoted.get(frag) ?? [];
	const when = writtenOf(tr.afterState);
	const instead = replaced.get(frag) ?? [];
	/** As many letters of what was and of what is, that are the same. */
	const same = (a: number, b: number, length: number) => {
		if (!length) return;
		const [from, to] = [before.between(a, a + length), after.between(b, b + length)];
		for (let [i, j, x, y] = [0, 0, 0, 0]; i < from.length && j < to.length;) {
			const [f, t] = [from[i], to[j]];
			const n = Math.min(f.text.length - x, t.text.length - y);
			// What is where it was is itself, and nothing else is; nor is a letter noted to have
			// come from elsewhere, though the word is the same.
			const isKnown =
				known.has(`${f.client}:${f.clock + x}`) || known.has(`${t.client}:${t.clock + y}`);
			if (!f.stayed && !t.stayed && !isKnown)
				all.push({
					from: { client: f.client, clock: f.clock + x },
					to: { client: t.client, clock: t.clock + y },
					length: n,
					seen: when
				});
			if ((x += n) === f.text.length) [i, x] = [i + 1, 0];
			if ((y += n) === t.text.length) [j, y] = [j + 1, 0];
		}
	};
	const gone: { from: number; to: number }[] = [];
	const made: { from: number; to: number }[] = [];
	/** Words that are not the same, from one place to another in each. */
	const differ = (a1: number, a2: number, b1: number, b2: number) => {
		const [x, y] = [before.text.slice(a1, a2), after.text.slice(b1, b2)];
		const most = Math.min(x.length, y.length);
		let head = 0;
		while (head < most && x[head] === y[head]) head++;
		// Two emoji may begin with the same half, and are not the same.
		head = Math.min(cutOf(x, head, -1), cutOf(y, head, -1));
		let tail = 0;
		while (tail < most - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
		tail = Math.min(
			x.length - cutOf(x, x.length - tail, 1),
			y.length - cutOf(y, y.length - tail, 1)
		);
		// Letters put into a word, or taken out of it, leave the others what they were. One word
		// in the place of another has none of that one's letters, though they be the same.
		if (head + tail === most) {
			same(a1, b1, head);
			same(a2 - tail, b2 - tail, tail);
			[a1, a2, b1, b2] = [a1 + head, a2 - tail, b1 + head, b2 - tail];
		} else {
			const to = after.between(b1, b2).find((x) => !x.stayed);
			for (const from of to ? before.between(a1, a2) : [])
				if (!from.stayed) instead.push({ from, to: to!, length: from.text.length });
		}
		if (a1 < a2) gone.push({ from: a1, to: a2 });
		if (b1 < b2) made.push({ from: b1, to: b2 });
	};
	const [a, b] = [before.words(), after.words()];
	const isSame = (i: number, j: number) => a[i].text === b[j].text && a[i].stayed === b[j].stayed;
	const startOf = (words: Word[], i: number) =>
		i < words.length ? words[i].from : (words.at(-1)?.to ?? 0);
	/** Finds the words that are in both, from one to another in each. */
	const compare = (first: number, endA: number, start: number, endB: number) => {
		let [i, j] = [first, start];
		while (i < endA && j < endB && isSame(i, j)) [i, j] = [i + 1, j + 1];
		let last = 0;
		while (endA - last > i && endB - last > j && isSame(endA - last - 1, endB - last - 1)) last++;
		same(startOf(a, first), startOf(b, start), startOf(a, i) - startOf(a, first));
		const [toA, toB] = [endA - last, endB - last];
		same(startOf(a, toA), startOf(b, toB), startOf(a, endA) - startOf(a, toA));
		const [n, m] = [toA - i, toB - j];
		let [fromA, fromB] = [i, j];
		if (n && m && n * m <= MANY) {
			// The most words that are in both in the same order.
			const [baseA, baseB] = [i, j];
			const worth = a.slice(i, toA).map((x) => (x.text.trim() ? 4 : 1));
			const best = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
			for (let x = n - 1; x >= 0; x--)
				for (let y = m - 1; y >= 0; y--)
					best[x][y] = isSame(baseA + x, baseB + y)
						? best[x + 1][y + 1] + worth[x]
						: Math.max(best[x + 1][y], best[x][y + 1]);
			for (let [x, y] = [0, 0]; x < n && y < m;) {
				let k = 0;
				while (x + k < n && y + k < m && isSame(baseA + x + k, baseB + y + k)) k++;
				if (!k) {
					if (best[x + 1][y] >= best[x][y + 1]) x++;
					else y++;
					continue;
				}
				const [p, q] = [startOf(a, baseA + x), startOf(b, baseB + y)];
				const length = startOf(a, baseA + x + k) - p;
				// A space is like any other.
				if (before.text.slice(p, p + length).trim()) {
					differ(startOf(a, fromA), p, startOf(b, fromB), q);
					same(p, q, length);
					[fromA, fromB] = [baseA + x + k, baseB + y + k];
				}
				[x, y] = [x + k, y + k];
			}
		} else if (n && m) {
			// Too many at once, so between each two words that were left as they were.
			const places = new Map(b.slice(j, toB).map((x, y) => [x.stayed, j + y]));
			let isCut = false;
			for (let x = i; x < toA; x++) {
				const y = a[x].stayed && a[x].text.trim() ? places.get(a[x].stayed) : undefined;
				if (y === undefined || y < fromB || !isSame(x, y)) continue;
				if (x > fromA || y > fromB) compare(fromA, x, fromB, y);
				[fromA, fromB] = [x + 1, y + 1];
				isCut = true;
			}
			if (isCut) return compare(fromA, toA, fromB, toB);
		}
		differ(startOf(a, fromA), startOf(a, toA), startOf(b, fromB), startOf(b, toB));
	};
	compare(0, a.length, 0, b.length);
	// What was taken from one place and put in another. The longest first: one word may be
	// like another by chance.
	const edges = new Set(b.flatMap((x) => [x.from, x.to]));
	const moved = new Set<number>();
	const written = [...new Set(made.map((x) => after.text.slice(x.from, x.to)))].join('\n');
	gone.sort((x, y) => y.to - y.from - (x.to - x.from));
	for (const { from, to } of gone) {
		const text = before.text.slice(from, to);
		if (!text.trim() || !written.includes(text)) continue;
		for (const [k, x] of made.entries()) {
			if (x.to - x.from < text.length) continue;
			const isEdge = (at: number) => at === x.from || at === x.to || edges.has(at);
			const here = after.text.slice(x.from, x.to);
			let i = here.indexOf(text);
			while (i >= 0 && !(isEdge(x.from + i) && isEdge(x.from + i + text.length)))
				i = here.indexOf(text, i + 1);
			if (i < 0) continue;
			const at = x.from + i;
			same(from, at, text.length);
			const rest = [
				{ from: x.from, to: at },
				{ from: at + text.length, to: x.to }
			];
			made.splice(k, 1, ...rest.filter((r) => r.from < r.to));
			moved.add(from);
			break;
		}
	}
	if (!isOwn) {
		const away = absent.get(frag) ?? [];
		const like = alike.get(frag) ?? [];
		// More at once than are remembered is a change to the whole text.
		for (const { from, to } of made.length > REMEMBERED ? [] : made) {
			const text = after.text.slice(from, to).trim();
			if (!text) continue;
			const isWord = (all: string, at: number, length: number) =>
				!/\S\S/.test(all.slice(Math.max(0, at - 1), at + 1).padStart(2)) &&
				!/\S\S/.test(all.slice(at + length - 1, at + length + 1));
			// The last that went, and all of it or a part.
			for (const x of away.toReversed()) {
				const [i, j] = [x.text.indexOf(text), text.indexOf(x.text)];
				const length = Math.min(text.length, x.text.length);
				if (i < 0 ? j < 0 || !isWord(text, j, length) : !isWord(x.text, i, length)) continue;
				const start = after.text.indexOf(text, from) + Math.max(j, 0);
				// One letter is like any other, but where it was.
				if (length < 2) {
					const by = after.beside(start, start + 1);
					if (!by.some((id, k) => id && id === x.by[k])) continue;
				}
				const was = x.letters.slice(Math.max(i, 0), Math.max(i, 0) + length);
				const now = after.between(start, start + length).flatMap(lettersOf);
				like.push(...was.map((letter, k) => ({ from: letter, to: now[k], length: 1 })));
				break;
			}
		}
		for (const { from, to } of gone.slice(-REMEMBERED)) {
			const text = before.text.slice(from, to).trim();
			if (!text || moved.has(from)) continue;
			const start = before.text.indexOf(text, from);
			const end = start + text.length;
			const letters = before.between(start, end).flatMap(lettersOf);
			away.push({ text, letters, by: before.beside(start, end) });
		}
		absent.set(frag, away.slice(-REMEMBERED));
		alike.set(frag, like);
	}
	unnoted.set(frag, all);
	replaced.set(frag, instead);
}
