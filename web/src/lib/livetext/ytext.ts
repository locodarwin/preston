// From a live document to the editor's nodes: reading one as the other, the
// smallest edits that turn one version of a text into the next, and cursors as
// places in the live document. The other way is write.ts. Reading never changes
// the document: a node that two people's edits have left in a shape the editor
// cannot hold is read as the text it has, where the usual binding deletes it.
import { Fragment, Mark, Slice, type Node as PNode, type Schema } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import * as Y from 'yjs';

type Attrs = Record<string, unknown>;

export function marksOf(
	attributes: Record<string, unknown> | undefined,
	schema: Schema
): readonly Mark[] {
	if (!attributes) return [];
	const marks: Mark[] = [];
	for (const name in attributes) {
		const type = schema.marks[name];
		const attrs = attributes[name];
		if (type && attrs !== null)
			marks.push(type.create(typeof attrs === 'object' ? (attrs as Attrs) : null));
	}
	// As the editor's own binding has it: bold code is both, though typing gives one or the other.
	return Mark.setFrom(marks);
}

function readInline(type: Y.XmlText, schema: Schema, out: PNode[]) {
	for (const d of type.toDelta() as { insert: unknown; attributes?: Attrs }[])
		if (typeof d.insert === 'string' && d.insert)
			out.push(schema.text(d.insert, marksOf(d.attributes, schema)));
}

/** The words of a node the editor cannot hold as it is, as paragraphs. */
function asParagraphs(children: PNode[], schema: Schema): PNode[] {
	const out: PNode[] = [];
	let line: PNode[] = [];
	const end = () => {
		if (line.length) out.push(schema.nodes.paragraph.create(null, line));
		line = [];
	};
	for (const c of children) {
		if (c.isInline) line.push(c);
		else {
			end();
			if (c.type.isInGroup('block')) out.push(c);
			else {
				const inner: PNode[] = [];
				c.forEach((n) => inner.push(n));
				out.push(...asParagraphs(inner, schema));
			}
		}
	}
	end();
	return out;
}

/** A node of the document as the editor has it: one, unless the editor cannot hold it. */
export function readNodes(el: Y.XmlElement, schema: Schema): PNode[] {
	const children: PNode[] = [];
	for (const c of el.toArray()) {
		if (c instanceof Y.XmlText) readInline(c, schema, children);
		else if (c instanceof Y.XmlElement) children.push(...readNodes(c, schema));
	}
	const type = schema.nodes[el.nodeName];
	if (type && !type.isText && type !== schema.topNodeType) {
		const attrs = el.getAttributes() as Attrs;
		const content = Fragment.fromArray(children);
		if (type.validContent(content)) return [type.create(attrs, content)];
		// Two people's edits can leave a list item with no first paragraph.
		try {
			const filled = type.createAndFill(attrs, content);
			if (filled && filled.textContent.length === textLength(children)) return [filled];
		} catch {
			// As text, below.
		}
	}
	return asParagraphs(children, schema);
}

const textLength = (nodes: PNode[]) => nodes.reduce((n, c) => n + c.textContent.length, 0);

/** One block of a text. One the editor cannot hold comes as whatever blocks have its words. */
export function readBlock(el: Y.XmlElement, schema: Schema): PNode[] {
	return readNodes(el, schema).map((n) =>
		n.isInline ? schema.nodes.paragraph.create(null, n) : n
	);
}

/** A text's blocks in its live document. */
export const blocksOf = (frag: Y.XmlFragment): Y.XmlElement[] =>
	frag.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);

/** A text as the editor's blocks: none for a document nothing was ever written in. */
export const readText = (frag: Y.XmlFragment, schema: Schema): PNode[] =>
	blocksOf(frag).flatMap((el) => readBlock(el, schema));

// The smallest edits between two versions of a line of text, so that what
// someone else changed is all that is redrawn and a cursor stays where it is.

export interface Hunk {
	fromA: number;
	toA: number;
	fromB: number;
	toB: number;
}

/** What a text block holds, a unit for each position in it. */
function units(block: PNode): unknown[] {
	const out: unknown[] = [];
	const sets: { marks: readonly Mark[]; id: number }[] = [];
	const markId = (marks: readonly Mark[]) => {
		if (!marks.length) return 0;
		for (const s of sets)
			if (s.marks.length === marks.length && s.marks.every((m, i) => m.eq(marks[i]))) return s.id;
		sets.push({ marks, id: hash(JSON.stringify(marks.map((m) => m.toJSON()))) });
		return sets[sets.length - 1].id;
	};
	block.forEach((n) => {
		const id = markId(n.marks);
		if (n.isText) for (let i = 0; i < n.text!.length; i++) out.push(n.text![i] + id);
		else {
			// Two pictures in one line are told apart by what they show, and one by its size.
			const is = `${n.type.name}:${JSON.stringify(n.attrs)}:${id}`;
			for (let i = 0; i < n.nodeSize; i++) out.push(`${i}:${is}`);
		}
	});
	return out;
}

function hash(s: string): number {
	let h = 7;
	for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
	return h || 1;
}

/** Past this many differences a line is replaced where it differs, whole. */
const MOST_EDITS = 400;

/** The differences between two lists, in order (Myers's method). */
export function hunks(a: ArrayLike<unknown>, b: ArrayLike<unknown>): Hunk[] {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}
	if (start === endA && start === endB) return [];
	const whole = [{ fromA: start, toA: endA, fromB: start, toB: endB }];
	const n = endA - start;
	const m = endB - start;
	if (!n || !m) return whole;
	const max = Math.min(n + m, MOST_EDITS);
	const v = new Int32Array(2 * max + 3);
	const trace: Int32Array[] = [];
	const mid = max + 1;
	let found = -1;
	outer: for (let d = 0; d <= max; d++) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			let x =
				k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1])
					? v[mid + k + 1]
					: v[mid + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[start + x] === b[start + y]) {
				x++;
				y++;
			}
			v[mid + k] = x;
			if (x >= n && y >= m) {
				found = d;
				break outer;
			}
		}
	}
	if (found < 0) return whole;
	const out: Hunk[] = [];
	let x = n;
	let y = m;
	for (let d = found; d > 0; d--) {
		const p = trace[d];
		const k = x - y;
		const down = k === -d || (k !== d && p[mid + k - 1] < p[mid + k + 1]);
		const fromK = down ? k + 1 : k - 1;
		const px = p[mid + fromK];
		const py = px - fromK;
		// Back along the part that is the same, then the one edit.
		while (x > (down ? px : px + 1) && y > (down ? py + 1 : py)) {
			x--;
			y--;
		}
		const h = { fromA: start + px, toA: start + x, fromB: start + py, toB: start + y };
		const next = out[out.length - 1];
		if (next && next.fromA === h.toA && next.fromB === h.toB) {
			next.fromA = h.fromA;
			next.fromB = h.fromB;
		} else out.push(h);
		x = px;
		y = py;
	}
	return out.reverse();
}

/**
 * Turns one block into its next version in a transaction, where they differ
 * and nowhere else. at is where the block starts.
 */
function editBlock(tr: Transaction, at: number, was: PNode, now: PNode) {
	if (was.eq(now)) return;
	if (was.isTextblock && now.isTextblock && was.sameMarkup(now)) {
		const edits = hunks(units(was), units(now));
		for (let i = edits.length - 1; i >= 0; i--) {
			const h = edits[i];
			tr.replace(at + 1 + h.fromA, at + 1 + h.toA, now.slice(h.fromB, h.toB));
		}
		return;
	}
	if (was.sameMarkup(now) && !was.isLeaf && !was.isTextblock) {
		// A list, a quote: from its first difference to its last.
		const a = was.content.findDiffStart(now.content);
		if (a !== null) {
			let { a: endA, b: endB } = was.content.findDiffEnd(now.content)!;
			const overlap = a - Math.min(endA, endB);
			if (overlap > 0) {
				endA += overlap;
				endB += overlap;
			}
			const slice = now.slice(a, endB);
			const $from = was.resolve(a);
			const $to = was.resolve(endA);
			if ($from.depth - slice.openStart === $to.depth - slice.openEnd) {
				// Just this step: the editor's own replace may look for another way for the pieces to
				// fit, and then throws, or leaves some of them behind.
				const size = tr.doc.content.size;
				const step = new ReplaceStep(at + 1 + a, at + 1 + endA, slice);
				if (!tr.maybeStep(step).failed) {
					if (tr.doc.nodeAt(at)?.eq(now)) return;
					const end = at + was.nodeSize + tr.doc.content.size - size;
					tr.replaceWith(at, end, now);
					return;
				}
			}
		}
	}
	tr.replaceWith(at, at + was.nodeSize, now);
}

/** What the editor shows of a text: each block of its live document, with the nodes drawn for it. */
export interface Drawn {
	el: Y.XmlElement;
	nodes: PNode[];
}

/**
 * Brings a text in the editor up to its live document. start is where it
 * begins, was the node the editor holds it in and drawn which block of the document
 * each is from; blocks that are the same objects keep their nodes. Returns the
 * new pairs, and the last place that changed, for undo to go to.
 */
export function editText(
	tr: Transaction,
	start: number,
	was: PNode,
	drawn: Drawn[],
	frag: Y.XmlFragment,
	dirty: (el: Y.XmlElement) => boolean,
	schema: Schema
): { drawn: Drawn[]; changedAt: number | null } {
	const before = new Map(drawn.map((d) => [d.el, d]));
	const next: Drawn[] = blocksOf(frag).map((el) => {
		const old = before.get(el);
		return old && !dirty(el) ? old : { el, nodes: readBlock(el, schema) };
	});
	const count = drawn.reduce((n, d) => n + d.nodes.length, 0);
	const nodes = next.flatMap((d) => d.nodes);
	const firstMap = tr.mapping.maps.length;
	// Where the editor and the pairs part ways (an empty text shows a
	// paragraph that no document has): whole.
	if (!count || !nodes.length || count !== was.childCount) {
		const content = nodes.length ? Fragment.fromArray(nodes) : null;
		if (content ? !content.eq(was.content) : was.childCount !== 1 || was.firstChild!.content.size)
			tr.replaceWith(
				start,
				start + was.content.size,
				content ?? Fragment.from(schema.nodes.paragraph.create())
			);
	} else {
		// Yjs never moves a block, so those in both are in the same order. From
		// the last to the first, so the places before stay as they are.
		const kept = new Set(next.map((d) => d.el));
		let i = drawn.length - 1;
		let j = next.length - 1;
		let pos = start + was.content.size;
		while (i >= 0 || j >= 0) {
			if (i >= 0 && j >= 0 && drawn[i].el === next[j].el) {
				const a = drawn[i--];
				const b = next[j--];
				const size = a.nodes.reduce((n, x) => n + x.nodeSize, 0);
				pos -= size;
				if (a === b) continue;
				if (a.nodes.length === 1 && b.nodes.length === 1)
					editBlock(tr, pos, a.nodes[0], b.nodes[0]);
				else tr.replaceWith(pos, pos + size, b.nodes);
				continue;
			}
			// A run of blocks that are only here, and a run only there, in one step.
			let size = 0;
			while (i >= 0 && !kept.has(drawn[i].el))
				size += drawn[i--].nodes.reduce((n, x) => n + x.nodeSize, 0);
			const added: PNode[] = [];
			while (j >= 0 && !before.has(next[j].el)) added.unshift(...next[j--].nodes);
			if (!size && !added.length) {
				// Not in the same order after all: nothing that Yjs does.
				tr.replaceWith(start, tr.mapping.slice(firstMap).map(start + was.content.size), nodes);
				break;
			}
			tr.replace(pos - size, pos, new Slice(Fragment.fromArray(added), 0, 0));
			pos -= size;
		}
	}
	let changedAt: number | null = null;
	const maps = tr.mapping.maps;
	for (let i = firstMap; i < maps.length; i++)
		maps[i].forEach((_a, _b, _from, to) => {
			const at = tr.mapping.slice(i + 1).map(to, -1);
			if (changedAt === null || at > changedAt) changedAt = at;
		});
	return { drawn: next, changedAt };
}

// Cursors: a place in a text, as the character it is beside.

/** How much of a line one thing in it takes up. */
const lengthOf = (c: Y.XmlElement | Y.XmlText | Y.XmlHook) =>
	c instanceof Y.XmlText ? c.length : 1;

/** A place in a text (a position from its start) as a Yjs relative position. */
export function toRelative(text: PNode, frag: Y.XmlFragment, pos: number) {
	const $pos = text.resolve(Math.max(0, Math.min(pos, text.content.size)));
	let el: Y.XmlFragment | Y.XmlElement = frag;
	for (let d = 0; d < $pos.depth; d++) {
		const child: unknown = blockAt(el, $pos.index(d));
		if (!(child instanceof Y.XmlElement)) return null;
		el = child;
	}
	if (!$pos.parent.isTextblock) return Y.createRelativePositionFromTypeIndex(el, $pos.index());
	let left = $pos.parentOffset;
	for (const c of el.toArray()) {
		const n = lengthOf(c);
		if (c instanceof Y.XmlText && left <= n)
			return Y.createRelativePositionFromTypeIndex(c, left, left ? -1 : 0);
		if (left < n) break;
		left -= n;
	}
	return Y.createRelativePositionFromTypeIndex(el, Math.min(el.length, $pos.index()));
}

const blockAt = (el: Y.XmlFragment | Y.XmlElement, i: number) => el.get(i);

/** Where a relative position is now, from the start of the text; null when it is gone. */
export function fromRelative(
	text: PNode,
	frag: Y.XmlFragment,
	relative: Y.RelativePosition
): number | null {
	const abs = frag.doc && Y.createAbsolutePositionFromRelativePosition(relative, frag.doc);
	if (!abs) return null;
	let type: unknown = abs.type;
	let offset = abs.index;
	const path: number[] = [];
	if (type instanceof Y.XmlText) {
		const parent = type.parent;
		if (!(parent instanceof Y.XmlElement)) return null;
		for (const c of parent.toArray()) {
			if (c === type) break;
			offset += lengthOf(c);
		}
		type = parent;
	} else if (type instanceof Y.XmlElement) {
		let n = 0;
		type
			.toArray()
			.slice(0, abs.index)
			.forEach((c) => (n += lengthOf(c)));
		offset = n;
	}
	while (type !== frag) {
		const { parent, _item } = type as Y.XmlElement;
		if (!(parent instanceof Y.XmlFragment) || _item?.deleted) return null;
		const at = parent.toArray().indexOf(type as Y.XmlElement);
		if (at < 0) return null;
		path.unshift(at);
		type = parent;
	}
	let node = text;
	let pos = 0;
	for (const i of path) {
		if (i >= node.childCount) return null;
		for (let k = 0; k < i; k++) pos += node.child(k).nodeSize;
		pos += 1;
		node = node.child(i);
	}
	if (!node.isTextblock) {
		for (let k = 0; k < Math.min(offset, node.childCount); k++) pos += node.child(k).nodeSize;
		return pos;
	}
	return pos + Math.min(offset, node.content.size);
}
