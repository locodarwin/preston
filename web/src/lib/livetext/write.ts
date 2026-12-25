// From the editor's nodes to a live document: the edits that turn what the document
// says into what the editor, or a text put in its place, says.
//
// The usual binding (y-tiptap) compares the two letter by letter and keeps
// every letter they share, so that "north" written over "south" keeps the end
// of the old word. The word then belongs to two people's edits: when someone
// else deletes the old one, half of the new one goes, and what they type in
// the old one lands in the middle of the new one. Here two versions of a line
// share whole words or nothing, and typing is written where it was typed.
import { Mark, type Node as PNode } from '@tiptap/pm/model';
import * as Y from 'yjs';
import { isHalved, isInside } from '../docs/letters';
import { recordMoves, type Went } from './moves';
import { hunks, marksOf, readBlock, readNodes, type Drawn, type Hunk } from './ytext';

/** Where a change put its text, as places in what holds it now. */
export interface Change {
	from: number;
	to: number;
}

type Box = Y.XmlFragment | Y.XmlElement;
/** What a node of the editor holds: other nodes, and the text between them in runs. */
type Child = PNode | PNode[];
/** What a node of the document holds, with its place in it. Texts side by side are one line. */
type Part = { at: number; length: number } & (
	{ el: Y.XmlElement; line?: undefined } | { line: Y.XmlText[]; el?: undefined }
);

/**
 * Writes a text, given as a node that holds its blocks. drawn is what the editor had for each
 * block that is still as it was then, which saves reading it, change is where it was typed, and
 * went how the editor came from what the document says to this.
 */
export function writeText(
	frag: Y.XmlFragment,
	now: PNode,
	drawn: ReadonlyMap<Y.XmlElement, PNode[]> = new Map(),
	change: Change | null = null,
	went?: Went
) {
	frag.doc!.transact((tr) => {
		write(frag, now, drawn, change);
		recordMoves(frag, tr, now, went);
	});
}
function write(
	frag: Y.XmlFragment,
	now: PNode,
	drawn: ReadonlyMap<Y.XmlElement, PNode[]>,
	change: Change | null
) {
	const parts = partsOf(frag);
	const { schema } = now.type;
	// A block the editor cannot hold is more than one there, and stays as long as they do.
	const same = (p: Part, at: number, back: boolean) => {
		const nodes = p.el && (drawn.get(p.el) ?? readBlock(p.el, schema));
		if (!nodes?.length) return 0;
		const from = back ? at - nodes.length : at;
		if (from < 0 || from + nodes.length > now.childCount) return 0;
		return nodes.every((n, i) => n.eq(now.child(from + i))) ? nodes.length : 0;
	};
	let head = 0;
	let first = 0;
	for (let n; head < parts.length && (n = same(parts[head], first, false)); head++) first += n;
	let tail = parts.length;
	let last = now.childCount;
	for (; tail > head; tail--) {
		const n = same(parts[tail - 1], last, true);
		if (!n || last - n < first) break;
		last -= n;
	}
	const children: PNode[] = [];
	let start = 0;
	for (let i = 0; i < first; i++) start += now.child(i).nodeSize;
	for (let i = first; i < last; i++) children.push(now.child(i));
	const end = parts[tail]?.at ?? frag.length;
	writeParts(frag, parts.slice(head, tail), end, children, start, change);
}

/** What the editor had for each block that has not changed since. */
export const knownOf = (drawn: Drawn[], dirty: ReadonlySet<Y.XmlElement>) =>
	new Map(drawn.filter((d) => !dirty.has(d.el)).map((d) => [d.el, d.nodes]));

function partsOf(box: Box): Part[] {
	const out: Part[] = [];
	box.toArray().forEach((c, at) => {
		const last = out.at(-1);
		if (c instanceof Y.XmlElement) out.push({ at, length: 1, el: c });
		else if (c instanceof Y.XmlText) {
			if (last?.line && last.at + last.length === at) {
				last.line.push(c);
				last.length++;
			} else out.push({ at, length: 1, line: [c] });
		}
	});
	return out;
}

function childrenOf(node: PNode): Child[] {
	const out: Child[] = [];
	node.forEach((n) => {
		const last = out.at(-1);
		if (!n.isText) out.push(n);
		else if (Array.isArray(last)) last.push(n);
		else out.push([n]);
	});
	return out;
}
const sizeOf = (c: Child) =>
	Array.isArray(c) ? c.reduce((n, t) => n + t.nodeSize, 0) : c.nodeSize;
const textOf = (c: Child) =>
	Array.isArray(c) ? c.map((t) => t.text).join('') : c.textBetween(0, c.content.size, '\n', '\n');

/**
 * Turns some of what a node of the document holds into what the editor
 * has there. end is the place after the last part, start where the first child is
 * in what holds it.
 */
function writeParts(
	box: Box,
	parts: Part[],
	end: number,
	children: Child[],
	start: number,
	change: Change | null
) {
	const pairs = align(parts, children);
	const starts: number[] = [];
	for (const c of children) {
		starts.push(start);
		start += sizeOf(c);
	}
	// From the last, so that the places before stay as they are.
	let i = parts.length - 1;
	let made: (Y.XmlElement | Y.XmlText)[] = [];
	const put = () => {
		if (made.length) box.insert(end, made);
		made = [];
	};
	/** Lets go of the parts after one. */
	const drop = (to: number) => {
		for (; i > to; i--) {
			const p = parts[i];
			// What was made stands after it.
			put();
			end = p.at;
			// An emptied line stays, for what someone else is typing in it.
			if (p.line)
				cutText(
					p.line,
					0,
					p.line.reduce((n, t) => n + t.length, 0)
				);
			else box.delete(p.at, 1);
		}
	};
	for (let j = children.length - 1; j >= 0; j--) {
		const child = children[j];
		const pair = pairs[j];
		if (pair < 0) {
			made.unshift(create(child));
			continue;
		}
		drop(pair);
		put();
		const p = parts[pair];
		if (p.line) writeLine(p.line, child as PNode[], within(change, starts[j], sizeOf(child)));
		else writeNode(p.el, child as PNode, within(change, starts[j] + 1, sizeOf(child) - 2));
		end = p.at;
		i--;
	}
	drop(-1);
	put();
}

/** A change as places in something it is wholly in, or null. */
const within = (c: Change | null, start: number, size: number): Change | null =>
	c && c.from >= start && c.to <= start + size ? { from: c.from - start, to: c.to - start } : null;

function writeNode(el: Y.XmlElement, now: PNode, change: Change | null) {
	const had = el.getAttributes() as Record<string, unknown>;
	for (const [key, value] of Object.entries(now.attrs)) {
		if (value === null || value === undefined) {
			if (key in had) el.removeAttribute(key);
		} else if (had[key] !== value && JSON.stringify(had[key]) !== JSON.stringify(value))
			el.setAttribute(key, value as string);
	}
	for (const key in had) if (!(key in now.attrs)) el.removeAttribute(key);
	const parts = partsOf(el);
	const children = childrenOf(now);
	const { schema } = now.type;
	const same = (p: Part | undefined, c: Child | undefined) => {
		if (!p?.el || !c || Array.isArray(c) || p.el.nodeName !== c.type.name) return false;
		const was = readNodes(p.el, schema);
		return was.length === 1 && was[0].eq(c);
	};
	let head = 0;
	let start = 0;
	while (same(parts[head], children[head])) start += sizeOf(children[head++]);
	let tail = 0;
	while (
		parts.length - tail > head &&
		children.length - tail > head &&
		same(parts[parts.length - 1 - tail], children[children.length - 1 - tail])
	)
		tail++;
	const end = parts[parts.length - tail]?.at ?? el.length;
	writeParts(
		el,
		parts.slice(head, parts.length - tail),
		end,
		children.slice(head, children.length - tail),
		start,
		change
	);
}

function create(child: Child): Y.XmlElement | Y.XmlText {
	if (Array.isArray(child)) {
		const text = new Y.XmlText();
		text.applyDelta(child.map((t) => ({ insert: t.text!, attributes: attributesOf(t.marks) })));
		return text;
	}
	const el = new Y.XmlElement(child.type.name);
	for (const [key, value] of Object.entries(child.attrs))
		if (value !== null && value !== undefined) el.setAttribute(key, value as string);
	el.insert(0, childrenOf(child).map(create));
	return el;
}

const attributesOf = (marks: readonly Mark[]) =>
	Object.fromEntries(marks.map((m) => [m.type.name, m.attrs]));

/** Past this many pairs to look at, the blocks that are there once pair up first, and then those between. */
const MOST_PAIRS = 40_000;

/** Which part each child is written over, in order, or -1: those with the most text in common. */
function align(parts: Part[], children: Child[]): number[] {
	const n = parts.length;
	const m = children.length;
	const out: number[] = Array(m).fill(-1);
	if (!n || !m) return out;
	const fits = (p: Part, c: Child) =>
		p.line ? Array.isArray(c) : !Array.isArray(c) && p.el.nodeName === c.type.name;
	if (n * m > MOST_PAIRS && alignLong(parts, children, fits, out)) return out;
	if (n * m > MOST_PAIRS || (n === 1 && m === 1)) {
		for (let i = 0; i < Math.min(n, m); i++) if (fits(parts[i], children[i])) out[i] = i;
		return out;
	}
	const had = parts.map((p) => (p.line ? textOfLine(p.line) : textOfEl(p.el)));
	const has = children.map(textOf);
	// best[i][j]: the most that parts from i and children from j can have in common.
	const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
	// A line whose words are in another now, as in the heading made of it, is not the empty one
	// beside that: whoever takes the change back would take that one away.
	const goes = had.map((a) => !!a && has.some((b) => !!b && shared(a, b) * 2 > b.length));
	const worth = (i: number, j: number) =>
		fits(parts[i], children[j]) && (has[j] || !goes[i]) ? 1 + shared(had[i], has[j]) : -1;
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--) {
			const w = worth(i, j);
			best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], w > 0 ? w + best[i + 1][j + 1] : 0);
		}
	for (let i = 0, j = 0; i < n && j < m;) {
		const w = worth(i, j);
		if (w > 0 && best[i][j] === w + best[i + 1][j + 1]) out[j++] = i++;
		else if (best[i][j] === best[i + 1][j]) i++;
		else j++;
	}
	return out;
}

/**
 * Pairs the blocks of a long stretch: first some that say the same, in the same order on both
 * sides, and then what is between two of them. Those are the ones whose text both sides have
 * just once, or, where every line is said again elsewhere, as many as can be. False if there
 * are none: they are then paired in the order they come.
 */
function alignLong(
	parts: Part[],
	children: Child[],
	fits: (p: Part, c: Child) => boolean,
	out: number[]
): boolean {
	const had = parts.map((p) => (p.line ? textOfLine(p.line) : textOfEl(p.el)));
	const has = children.map(textOf);
	const places = placesOf(had);
	const once: [i: number, j: number][] = [];
	for (const [text, j] of placesOf(has)) {
		const i = places.get(text) ?? -1;
		if (text && i >= 0 && j >= 0) once.push([i, j]);
	}
	let kept = inOrder(once.sort((a, b) => a[1] - b[1]));
	if (!kept.length) kept = sameLines(had, has);
	kept = kept.filter(([i, j]) => fits(parts[i], children[j]));
	if (!kept.length) return false;
	let [i, j] = [0, 0];
	for (const [toI, toJ] of [...kept, [parts.length, children.length]]) {
		const between = align(parts.slice(i, toI), children.slice(j, toJ));
		between.forEach((pair, at) => (out[j + at] = pair < 0 ? -1 : i + pair));
		if (toJ < children.length) out[toJ] = toI;
		[i, j] = [toI + 1, toJ + 1];
	}
	return true;
}

/** The places of the lines that are the same in two texts, by the fewest differences between them. */
function sameLines(had: string[], has: string[]): [number, number][] {
	const out: [number, number][] = [];
	let [i, j] = [0, 0];
	for (const h of [...hunks(had, has), { fromA: had.length, toA: 0, fromB: has.length, toB: 0 }]) {
		while (i < h.fromA) out.push([i++, j++]);
		[i, j] = [h.toA, h.toB];
	}
	return out;
}

/** Where each text is, or -1 for one that is there more than once. */
function placesOf(texts: string[]): Map<string, number> {
	const out = new Map<string, number>();
	texts.forEach((text, at) => out.set(text, out.has(text) ? -1 : at));
	return out;
}

/** The most of some pairs, in the order of their second, that have their first in order too. */
function inOrder(pairs: [number, number][]): [number, number][] {
	// ends[n]: the pair with the lowest first that n + 1 pairs in order can end with.
	const ends: number[] = [];
	const before: number[] = [];
	pairs.forEach(([i], at) => {
		let [low, high] = [0, ends.length];
		while (low < high) {
			const mid = (low + high) >> 1;
			if (pairs[ends[mid]][0] < i) low = mid + 1;
			else high = mid;
		}
		before[at] = low ? ends[low - 1] : -1;
		ends[low] = at;
	});
	const out: [number, number][] = [];
	for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at]) out.unshift(pairs[at]);
	return out;
}

/** How long a beginning, or an end, two texts have in common. */
function shared(a: string, b: string): number {
	const most = Math.min(a.length, b.length);
	let head = 0;
	while (head < most && a[head] === b[head]) head++;
	let tail = 0;
	while (tail < most && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	return Math.max(head, tail);
}

// Lines of text

const textOfLine = (line: Y.XmlText[]) =>
	line
		.flatMap((t) => (t.toDelta() as { insert: unknown }[]).map((d) => d.insert))
		.filter((s) => typeof s === 'string')
		.join('');
const textOfEl = (el: Y.XmlElement): string =>
	partsOf(el)
		.map((p) => (p.line ? textOfLine(p.line) : textOfEl(p.el)))
		.join(el.length > 1 ? '\n' : '');

/** Runs something over the texts that hold a stretch of a line, from the last. */
function over(
	line: Y.XmlText[],
	from: number,
	to: number,
	run: (t: Y.XmlText, from: number, length: number) => void
) {
	const starts: number[] = [];
	let at = 0;
	for (const t of line) {
		starts.push(at);
		at += t.length;
	}
	for (let i = line.length - 1; i >= 0; i--) {
		const a = Math.max(from, starts[i]);
		const b = Math.min(to, starts[i] + line[i].length);
		if (b > a) run(line[i], a - starts[i], b - a);
	}
}
const cutText = (line: Y.XmlText[], from: number, to: number) =>
	over(line, from, to, (t, at, length) => t.delete(at, length));

function putText(line: Y.XmlText[], at: number, runs: PNode[]) {
	let t = line[0];
	for (const next of line.slice(1)) {
		if (at <= t.length) break;
		at -= t.length;
		t = next;
	}
	for (const run of runs) {
		t.insert(at, run.text!, attributesOf(run.marks));
		at += run.nodeSize;
	}
}

/** A stretch of a line's text, in its runs. */
function stretch(runs: PNode[], from: number, to: number): PNode[] {
	const out: PNode[] = [];
	let at = 0;
	for (const r of runs) {
		const a = Math.max(from - at, 0);
		const b = Math.min(to - at, r.nodeSize);
		if (b > a) out.push(r.cut(a, b));
		at += r.nodeSize;
	}
	return out;
}

function writeLine(line: Y.XmlText[], now: PNode[], change: Change | null) {
	const edits = lineEdits(textOfLine(line), textOf(now), change);
	for (const h of edits.reverse()) {
		if (h.toA > h.fromA) cutText(line, h.fromA, h.toA);
		if (h.toB > h.fromB) putText(line, h.fromA, stretch(now, h.fromB, h.toB));
	}
	writeMarks(line, now);
}

/** Formats a line whose letters are right, where it is not as it should be. */
function writeMarks(line: Y.XmlText[], now: PNode[]) {
	if (!now.length) return;
	const { schema } = now[0].type;
	const has = line.flatMap((t) => t.toDelta() as { insert: string; attributes?: object }[]);
	const wrong: { from: number; to: number; attributes: Record<string, unknown> }[] = [];
	let at = 0;
	let i = 0;
	let used = 0;
	for (const run of now) {
		for (let left = run.nodeSize; left > 0 && i < has.length;) {
			const d = has[i];
			const n = Math.min(left, d.insert.length - used);
			const had = (d.attributes ?? {}) as Record<string, unknown>;
			if (!Mark.sameSet(marksOf(had, schema), run.marks)) {
				const attributes: Record<string, unknown> = attributesOf(run.marks);
				for (const key in had) attributes[key] ??= null;
				wrong.push({ from: at, to: at + n, attributes });
			}
			at += n;
			left -= n;
			used += n;
			if (used === d.insert.length) {
				i++;
				used = 0;
			}
		}
	}
	for (const w of wrong.reverse())
		over(line, w.from, w.to, (t, from, length) => t.format(from, length, { ...w.attributes }));
}

/**
 * The edits from one version of a line to the next: where the change was
 * made, when that is known, and otherwise by whole words.
 */
export function lineEdits(a: string, b: string, change: Change | null): Hunk[] {
	if (a === b) return [];
	if (change) {
		const { from, to } = change;
		const toA = a.length - (b.length - to);
		if (toA >= from && a.slice(0, from) === b.slice(0, from) && a.slice(toA) === b.slice(to))
			return [{ fromA: from, toA, fromB: from, toB: to }];
	}
	const shorter = a.length < b.length ? a : b;
	const most = shorter.length;
	let head = 0;
	while (head < most && a[head] === b[head]) head++;
	let tail = 0;
	while (tail < most && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	if (head + tail >= most) {
		// Only put in, or only taken out. Anywhere from here to there says the same.
		let at = head;
		for (let s = head; s >= most - tail; s--)
			if (breakAt(shorter, s) > breakAt(shorter, at)) at = s;
		return [{ fromA: at, toA: a.length - (most - at), fromB: at, toB: b.length - (most - at) }];
	}
	const [wordsA, wordsB] = [words(a), words(b)];
	return joinClose(
		hunks(wordsA.list, wordsB.list).map((h) => ({
			fromA: wordsA.at[h.fromA],
			toA: wordsA.at[h.toA],
			fromB: wordsB.at[h.fromB],
			toB: wordsB.at[h.toB]
		}))
	);
}

/** A text in words and the spaces between them, with where each starts and where the last ends. */
function words(text: string) {
	const list = text.match(/\s|\S+/g) ?? [];
	const at = [0];
	for (const w of list) at.push(at[at.length - 1] + w.length);
	return { list, at };
}

const LETTER = /[\p{L}\p{N}\p{M}]/u;
const OPENS = /[\p{Ps}\p{Pi}<]/u;
const CLOSES = /[\p{Pe}\p{Pf}>.,;:!?]/u;

/** How likely it is that words were put in, or taken out, at a place in a text. */
function breakAt(text: string, at: number): number {
	if (at === 0 || at === text.length) return 4;
	// Never inside an emoji, or between a letter and its accent.
	if (isHalved(text, at)) return -2;
	if (isInside(text, at)) return -1;
	const [before, after] = [text[at - 1], text[at]];
	if (/\s/.test(before + after)) return 3;
	if (LETTER.test(before) && LETTER.test(after)) return 0;
	return OPENS.test(before) || CLOSES.test(after) ? 1 : 2;
}

/** Edits a few letters apart as one, so that a phrase put in another's place is written whole. */
function joinClose(edits: Hunk[]): Hunk[] {
	const out: Hunk[] = [];
	for (const h of edits) {
		const last = out.at(-1);
		if (last && h.fromA - last.toA <= 4) {
			last.toA = h.toA;
			last.toB = h.toB;
		} else out.push(h);
	}
	return out;
}
