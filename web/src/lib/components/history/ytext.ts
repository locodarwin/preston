// From a note's live document to the editor's nodes, and what differs between two
// lists. The other way is write.ts. Reading never changes the document: a node
// that two people's edits have left in a shape the editor cannot hold is read as
// the text it has, where the editor's own binding deletes it.
import { Fragment, type Mark, type Node as PNode, type Schema } from '@tiptap/pm/model';
import * as Y from 'yjs';

type Attrs = Record<string, unknown>;

export function marksOf(
	attributes: Record<string, unknown> | undefined,
	schema: Schema
): readonly Mark[] {
	if (!attributes) return [];
	let marks: readonly Mark[] = [];
	for (const name in attributes) {
		const type = schema.marks[name];
		const attrs = attributes[name];
		if (type && attrs !== null)
			marks = type.create(typeof attrs === 'object' ? (attrs as Attrs) : null).addToSet(marks);
	}
	return marks;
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

/** One block of a document. One the editor cannot hold comes as whatever blocks have its words. */
export function readBlock(el: Y.XmlElement, schema: Schema): PNode[] {
	return readNodes(el, schema).map((n) =>
		n.isInline ? schema.nodes.paragraph.create(null, n) : n
	);
}

/** A document's own blocks. */
export const blocksOf = (frag: Y.XmlFragment): Y.XmlElement[] =>
	frag.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);

/** A document's text as the editor's blocks. */
export const readText = (frag: Y.XmlFragment, schema: Schema): PNode[] =>
	blocksOf(frag).flatMap((el) => readBlock(el, schema));

// What differs between two lists.

export interface Hunk {
	fromA: number;
	toA: number;
	fromB: number;
	toB: number;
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
