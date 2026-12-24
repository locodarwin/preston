// What changed between two versions of a note, paragraph by paragraph and word
// by word within one, for its history. A paragraph
// that was split, joined, or rewritten in part is shown as one that changed
// and not as one gone and another come. The same rows say which paragraphs a
// restore replaces, so what is shown is what is put back.
import type { Node as PNode } from '@tiptap/pm/model';
import { count, countWords } from './words';
import { hunks } from '../../livetext/ytext';
import { wordDiff, type Change } from '../../wordDiff';

/** Stands for the end of a paragraph inside a text that covers several. */
export const BREAK = '\ue000';
/** Stands for a picture or anything else in a line that is no text. */
const THING = '\ufffc';

export interface Row {
	/**
	 * `changed` has the words in changes, or in inner for a list or a quote.
	 * `format` has the same words, which look different.
	 */
	kind: 'same' | 'changed' | 'format' | 'added' | 'removed';
	/** Which blocks of the earlier text it is about: from the first, up to but not with the second. */
	then: [number, number];
	/** Which blocks of the later text. */
	now: [number, number];
	/** Words that are only in the earlier text, and only in the later one. */
	removed: number;
	added: number;
	changes?: Change[];
	inner?: Row[];
}

export interface Comparison {
	rows: Row[];
	removed: number;
	added: number;
}

/** A block as text a letter for each place in it, so lengths in one are places in the other. */
export function lineOf(block: PNode): string {
	let out = '';
	block.forEach((n) => {
		if (n.isText) out += n.text!;
		else out += (n.type.name === 'hardBreak' ? '\n' : THING) + THING.repeat(n.nodeSize - 1);
	});
	return out;
}

const keys = new WeakMap<PNode, string>();

/**
 * What a block says and how it looks. Two blocks with one key are the same to
 * a reader: spaces at a line's ends, which Markdown does not keep, are left out.
 */
function keyOf(block: PNode): string {
	const known = keys.get(block);
	if (known !== undefined) return known;
	const attrs = Object.entries(block.attrs).filter(([, v]) => v !== null && v !== undefined);
	let key = `${block.type.name}${attrs.length ? JSON.stringify(attrs) : ''}`;
	if (block.isTextblock) {
		const runs: [string, string][] = [];
		block.forEach((n) => {
			const text = n.isText ? n.text! : `${THING}${n.type.name}${JSON.stringify(n.attrs)}`;
			const marks = n.marks.length ? JSON.stringify(n.marks.map((m) => m.toJSON())) : '';
			const last = runs.at(-1);
			if (last?.[0] === marks) last[1] += text;
			else runs.push([marks, text]);
		});
		if (runs.length) {
			runs[0][1] = runs[0][1].trimStart();
			runs.at(-1)![1] = runs.at(-1)![1].trimEnd();
		}
		key += runs
			.filter(([, text]) => text)
			.map(([marks, text]) => `|${marks}|${text.replace(/\u00a0/g, ' ')}`)
			.join('');
	} else block.forEach((n) => (key += `(${keyOf(n)})`));
	keys.set(block, key);
	return key;
}

const isEmptyLine = (b: PNode) => b.type.name === 'paragraph' && !lineOf(b).trim();

/** How many blocks there are before the empty lines at the end, which Markdown does not keep. */
export function lengthOf(blocks: readonly PNode[]): number {
	let n = blocks.length;
	while (n && isEmptyLine(blocks[n - 1])) n--;
	return n;
}

// Pairing the blocks that changed

interface Bag {
	words: Map<string, number>;
	size: number;
}
const bags = new WeakMap<PNode, Bag>();
/** Where words are not parted by spaces, each letter is counted as one. */
const WORD =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}]+/gu;
function bagOf(block: PNode): Bag {
	const known = bags.get(block);
	if (known) return known;
	const words = new Map<string, number>();
	const text = block.isTextblock
		? lineOf(block)
		: block.textBetween(0, block.content.size, ' ', ' ');
	const list = text.toLowerCase().match(WORD) ?? [];
	for (const w of list) words.set(w, (words.get(w) ?? 0) + 1);
	const bag = { words, size: list.length };
	bags.set(block, bag);
	return bag;
}

/** How many words some blocks have in common with some others. */
function common(a: Bag[], b: Bag[]): number {
	let n = 0;
	const [few, many] = a.length <= b.length ? [a, b] : [b, a];
	const [one] = few;
	for (const [w, had] of one.words) {
		let has = 0;
		for (const m of many) has += m.words.get(w) ?? 0;
		n += Math.min(had, has);
	}
	return n;
}

/** Two paragraphs share this much of their words, or they are not the same one written over. */
const COST = 0.2;
/** Past this many pairs to look at, blocks are paired in the order they come. */
const MOST_PAIRS = 10_000;

/** What a block written over may be: a line of words for another, or a list for a list. */
const fits = (a: PNode, b: PNode) =>
	a.isTextblock ? b.isTextblock : !a.isLeaf && a.type.name === b.type.name;

type Pair = { a: [number, number]; b: [number, number] };

/** Which of these blocks became which, in order: one for one, or one for two next to each other. */
function pairs(a: readonly PNode[], b: readonly PNode[]): Pair[] {
	const n = a.length;
	const m = b.length;
	if (!n || !m) return [];
	const bagA = a.map(bagOf);
	const bagB = b.map(bagOf);
	const worth = (i: number, ni: number, j: number, nj: number): number => {
		if (i + ni > n || j + nj > m) return -1;
		// Only lines of words are split and joined.
		for (let x = 0; x < ni; x++)
			for (let y = 0; y < nj; y++)
				if (!fits(a[i + x], b[j + y]) || (ni + nj > 2 && !a[i + x].isTextblock)) return -1;
		const as = bagA.slice(i, i + ni);
		const bs = bagB.slice(j, j + nj);
		const size = as.reduce((s, x) => s + x.size, 0) + bs.reduce((s, x) => s + x.size, 0);
		return size ? common(as, bs) - COST * size : -1;
	};
	const out: Pair[] = [];
	if (n * m > MOST_PAIRS) {
		for (let i = 0; i < Math.min(n, m); i++)
			if (worth(i, 1, i, 1) > 0) out.push({ a: [i, i + 1], b: [i, i + 1] });
		return out;
	}
	const WAYS = [
		[1, 1],
		[1, 2],
		[2, 1]
	] as const;
	// best[i][j]: the most that is kept from i and j on, and how it goes on from there.
	const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
	const way = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--) {
			let most = best[i + 1][j];
			let how = 3;
			if (best[i][j + 1] > most) {
				most = best[i][j + 1];
				how = 4;
			}
			WAYS.forEach(([ni, nj], k) => {
				const w = worth(i, ni, j, nj);
				if (w > 0 && w + best[i + ni][j + nj] > most) {
					most = w + best[i + ni][j + nj];
					how = k;
				}
			});
			best[i][j] = most;
			way[i][j] = how;
		}
	for (let i = 0, j = 0; i < n && j < m;) {
		const how = way[i][j];
		if (how === 3) i++;
		else if (how === 4) j++;
		else {
			const [ni, nj] = WAYS[how];
			out.push({ a: [i, i + ni], b: [j, j + nj] });
			i += ni;
			j += nj;
		}
	}
	return out;
}

// Words

/**
 * The changes with those that are a few words apart as one: a phrase put in
 * another's place reads as that, and not as every "the" the two have in common.
 */
export function tidy(changes: Change[]): Change[] {
	interface Edit {
		same: string;
		removed: string;
		added: string;
	}
	// Each edit with what is unchanged before it.
	const edits: Edit[] = [];
	let same = '';
	let open: Edit | null = null;
	for (const c of changes) {
		if (c.kind === 'same') {
			open = null;
			same += c.text;
			continue;
		}
		if (!open) {
			open = { same, removed: '', added: '' };
			edits.push(open);
			same = '';
		}
		open[c.kind] += c.text;
	}
	const size = (e: Edit) => Math.max(countWords(e.removed), countWords(e.added));
	for (let i = 1; i < edits.length;) {
		const [before, after] = [edits[i - 1], edits[i]];
		const words = countWords(after.same);
		const close =
			!after.same.includes(BREAK) &&
			(!words || (words <= 3 && words * 2 <= size(before) && words * 2 <= size(after)));
		if (!close) {
			i++;
			continue;
		}
		before.removed += after.same + after.removed;
		before.added += after.same + after.added;
		edits.splice(i, 1);
		// It is larger now, and may reach the one before it.
		if (i > 1) i--;
	}
	const out: Change[] = [];
	const put = (kind: Change['kind'], text: string) => text && out.push({ kind, text });
	for (const e of edits) {
		put('same', e.same);
		put('removed', e.removed);
		put('added', e.added);
	}
	put('same', same);
	return out;
}

const wordsIn = (changes: Change[], kind: Change['kind']) =>
	changes.reduce((n, c) => n + (c.kind === kind ? countWords(c.text) : 0), 0);

// The whole

/** What turns the blocks of an earlier text into those of a later one. */
export function compare(then: readonly PNode[], now: readonly PNode[]): Comparison {
	const rows: Row[] = [];
	const a = then.slice(0, lengthOf(then));
	const b = now.slice(0, lengthOf(now));
	const words = (n: PNode) => count(n).words;
	const same = (i: number, j: number) =>
		rows.push({ kind: 'same', then: [i, i + 1], now: [j, j + 1], removed: 0, added: 0 });
	const gone = (i: number, j: number) =>
		rows.push({
			kind: 'removed',
			then: [i, i + 1],
			now: [j, j],
			removed: words(a[i]),
			added: 0
		});
	const come = (i: number, j: number) =>
		rows.push({ kind: 'added', then: [i, i], now: [j, j + 1], removed: 0, added: words(b[j]) });
	const became = (p: Pair) => {
		const [from, to] = [a.slice(...p.a), b.slice(...p.b)];
		const base = { then: p.a, now: p.b };
		if (!from[0].isTextblock) {
			const inner = compare(childrenOf(from[0]), childrenOf(to[0]));
			const words = inner.removed + inner.added;
			rows.push({
				kind: words ? 'changed' : 'format',
				...base,
				removed: inner.removed,
				added: inner.added,
				inner: inner.rows
			});
			return;
		}
		const [was, is] = [from, to].map((x) => x.map((n) => lineOf(n).trimEnd()).join(BREAK));
		const changes = tidy(wordDiff(was, is));
		rows.push({
			kind: changes.some((c) => c.kind !== 'same') ? 'changed' : 'format',
			...base,
			removed: wordsIn(changes, 'removed'),
			added: wordsIn(changes, 'added'),
			changes
		});
	};
	let i = 0;
	let j = 0;
	for (const h of [
		...hunks(a.map(keyOf), b.map(keyOf)),
		{ fromA: a.length, toA: a.length, fromB: b.length, toB: b.length }
	]) {
		while (i < h.fromA) same(i++, j++);
		for (const p of pairs(a.slice(h.fromA, h.toA), b.slice(h.fromB, h.toB))) {
			const at: Pair = {
				a: [p.a[0] + h.fromA, p.a[1] + h.fromA],
				b: [p.b[0] + h.fromB, p.b[1] + h.fromB]
			};
			while (i < at.a[0]) gone(i++, j);
			while (j < at.b[0]) come(i, j++);
			became(at);
			[i, j] = [at.a[1], at.b[1]];
		}
		while (i < h.toA) gone(i++, j);
		while (j < h.toB) come(i, j++);
	}
	return {
		rows,
		removed: rows.reduce((n, r) => n + r.removed, 0),
		added: rows.reduce((n, r) => n + r.added, 0)
	};
}

export function childrenOf(node: PNode): PNode[] {
	const out: PNode[] = [];
	node.forEach((n) => out.push(n));
	return out;
}

/** Blocks of the later text to be replaced with some of the earlier one. */
export interface BlockEdit {
	from: number;
	to: number;
	blocks: PNode[];
}

/** What puts these rows back as they were, and leaves every other block as it is. */
export function restoring(rows: readonly Row[], then: readonly PNode[]): BlockEdit[] {
	const out: BlockEdit[] = [];
	for (const r of rows) {
		if (r.kind === 'same') continue;
		const blocks = then.slice(...r.then);
		const last = out.at(-1);
		if (last?.to === r.now[0]) {
			last.to = r.now[1];
			last.blocks.push(...blocks);
		} else out.push({ from: r.now[0], to: r.now[1], blocks });
	}
	return out;
}

/**
 * Finds a row again among those of a comparison made anew, with the text as it is now: the
 * same paragraph of the earlier text, beside the same words. None where someone has changed
 * them meanwhile. `was` is the later text that the row is of.
 */
export function findAgain(row: Row, was: readonly PNode[], rows: readonly Row[], now: PNode[]) {
	const text = (blocks: readonly PNode[], r: Row) =>
		blocks
			.slice(...r.now)
			.map((b) => b.textContent)
			.join('\n');
	const wanted = text(was, row);
	return (
		rows
			.filter(
				(r) =>
					r.kind === row.kind &&
					r.then[0] === row.then[0] &&
					r.then[1] === row.then[1] &&
					text(now, r) === wanted
			)
			// The same words may have been added twice: the one nearest to where it was.
			.sort((a, b) => Math.abs(a.now[0] - row.now[0]) - Math.abs(b.now[0] - row.now[0]))
			.slice(0, 1)
	);
}
