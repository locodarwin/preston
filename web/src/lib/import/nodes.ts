// Building bodies: small makers of the editor's nodes and marks, and the
// tidying that keeps what an import makes inside the schema
// (docs/extensions.ts). No editor code is loaded here.
import type { JSONContent } from '@tiptap/core';
import { cleanText } from './common';

export type Mark = NonNullable<JSONContent['marks']>[number];

export const INLINE = new Set(['text', 'image', 'hardBreak']);
export const isInline = (n: JSONContent) => INLINE.has(n.type ?? '');

export const text = (s: string, marks: Mark[] = []): JSONContent =>
	marks.length ? { type: 'text', text: s, marks } : { type: 'text', text: s };
export const br = (): JSONContent => ({ type: 'hardBreak' });
export const rule = (): JSONContent => ({ type: 'horizontalRule' });
export const linkMark = (href: string): Mark => ({ type: 'link', attrs: { href } });
export const MONO: Mark = { type: 'textStyle', attrs: { font: 'jetbrains-mono', size: null } };
export const SMALL: Mark = { type: 'textStyle', attrs: { font: null, size: 'small' } };
export const LARGE: Mark = { type: 'textStyle', attrs: { font: null, size: 'large' } };

export const codeBlock = (code: string, language: string | null = null): JSONContent => ({
	type: 'codeBlock',
	attrs: { language },
	...(code ? { content: [text(code)] } : {})
});

/**
 * Marks as the schema takes them: one of each kind, a font and a size in one
 * mark, and code, which goes with no other mark, as the code font beside them.
 */
function settle(marks: Mark[]): Mark[] {
	const out = new Map<string, Mark>();
	for (const m of marks) {
		const had = out.get(m.type);
		if (m.type === 'textStyle' && had)
			out.set(m.type, {
				type: m.type,
				attrs: {
					font: m.attrs?.font ?? had.attrs?.font ?? null,
					size: m.attrs?.size ?? had.attrs?.size ?? null
				}
			});
		else if (!had) out.set(m.type, m);
	}
	if (out.has('code') && out.size > 1) {
		out.delete('code');
		return settle([...out.values(), MONO]);
	}
	return [...out.values()];
}

/** The nodes with a mark added to every text (and picture) in them. */
export function withMark(nodes: JSONContent[], mark: Mark): JSONContent[] {
	return nodes.map((n) => {
		if (n.type === 'text' || (n.type === 'image' && mark.type === 'link'))
			return { ...n, marks: settle([...(n.marks ?? []), mark]) };
		if (n.type === 'codeBlock' || n.type === 'foldTitle' || !n.content) return n;
		return { ...n, content: withMark(n.content, mark) };
	});
}

const sameMarks = (a: Mark[] | undefined, b: Mark[] | undefined) =>
	a === b || JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/** Inline nodes joined where their marks are the same, without empty texts. */
export function tidy(nodes: JSONContent[]): JSONContent[] {
	const out: JSONContent[] = [];
	for (const n of nodes) {
		if (n.type !== 'text') {
			out.push(n);
			continue;
		}
		if (!n.text) continue;
		const marks = n.marks?.length ? settle(n.marks) : undefined;
		const last = out[out.length - 1];
		if (last?.type === 'text' && sameMarks(last.marks, marks)) last.text += n.text;
		else out.push(marks ? { type: 'text', text: n.text, marks } : { type: 'text', text: n.text });
	}
	return out;
}

/** Inline nodes as a line of a page: no spaces or breaks at its ends. */
export function trimInline(nodes: JSONContent[]): JSONContent[] {
	const out = tidy(nodes);
	const drop = (n: JSONContent | undefined) => n?.type === 'hardBreak';
	for (;;) {
		const first = out[0];
		if (first?.type === 'text') {
			first.text = first.text!.replace(/^[ \t\n]+/, '');
			if (first.text) break;
		} else if (!drop(first)) break;
		out.shift();
	}
	for (;;) {
		const last = out[out.length - 1];
		if (last?.type === 'text') {
			last.text = last.text!.replace(/[ \t\n]+$/, '');
			if (last.text) break;
		} else if (!drop(last)) break;
		out.pop();
	}
	return out;
}

export const paragraph = (content: JSONContent[] = []): JSONContent =>
	content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
export const heading = (level: number, content: JSONContent[]): JSONContent => ({
	type: 'heading',
	attrs: { level: Math.min(6, Math.max(1, level)) },
	...(content.length ? { content } : {})
});

/** Text and blocks in one run as blocks alone: the text between them in paragraphs. */
export function flowToBlocks(flow: JSONContent[]): JSONContent[] {
	const out: JSONContent[] = [];
	let line: JSONContent[] = [];
	const flush = () => {
		const content = trimInline(line);
		if (content.length) out.push(paragraph(content));
		line = [];
	};
	for (const n of flow) {
		if (isInline(n)) line.push(n);
		else {
			flush();
			out.push(n);
		}
	}
	flush();
	return out;
}

export const orEmpty = (blocks: JSONContent[]): JSONContent[] =>
	blocks.length ? blocks : [paragraph()];

/** A list item's content, which has to begin with a paragraph. */
export const itemContent = (blocks: JSONContent[]): JSONContent[] =>
	blocks[0]?.type === 'paragraph' ? blocks : [paragraph(), ...blocks];

export const docOf = (blocks: JSONContent[]): JSONContent => ({
	type: 'doc',
	content: orEmpty(blocks)
});

/** A node's words, with a line break where it has one. */
export function plain(n: JSONContent): string {
	if (n.type === 'text') return n.text ?? '';
	if (n.type === 'hardBreak') return '\n';
	return (n.content ?? []).map(plain).join('');
}

/** A foldable section. Its title is plain words alone. */
export const fold = (title: string, blocks: JSONContent[], open = false): JSONContent => {
	const words = cleanText(title).replace(/\s+/g, ' ').trim();
	return {
		type: 'fold',
		attrs: { open },
		content: [
			words ? { type: 'foldTitle', content: [text(words)] } : { type: 'foldTitle' },
			...orEmpty(blocks)
		]
	};
};
export const callout = (kind: string, blocks: JSONContent[]): JSONContent => ({
	type: 'callout',
	attrs: { kind },
	content: orEmpty(blocks)
});

const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾';
const LOWERED = '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎';
const PLAIN = '0123456789+-=()';

/**
 * Raised or lowered text, which the editor has no mark for. Numbers become
 * the characters made for it (H₂O, x²); anything else stays as typed, small.
 */
export function script(nodes: JSONContent[], up: boolean): JSONContent[] {
	const chars = up ? RAISED : LOWERED;
	const all = nodes.map(plain).join('');
	if (nodes.every((n) => n.type === 'text') && /^[0-9+\-=()]+$/.test(all))
		return nodes.map((n) => ({
			...n,
			text: [...n.text!].map((c) => chars[PLAIN.indexOf(c)]).join('')
		}));
	return withMark(nodes, SMALL);
}

export interface Cell {
	header: boolean;
	align?: 'left' | 'center' | 'right' | null;
	colspan?: number;
	/** The cell goes on with the one above it. */
	joined?: boolean;
	blocks: JSONContent[];
}

/** The most columns a table keeps, and the most cells one may have once squared off. */
export const MAX_COLUMNS = 100;
const MAX_CELLS = 200_000;

/**
 * A table of rows whose cells may span columns and go on from the row above.
 * Every row comes out as wide as the widest, as the editor needs.
 */
export function table(rows: Cell[][]): JSONContent | null {
	interface Placed {
		row: number;
		col: number;
		width: number;
		height: number;
		cell: Cell;
	}
	const grid: (Placed | undefined)[][] = [];
	let width = 0;
	rows.forEach((cells, r) => {
		const line: (Placed | undefined)[] = (grid[r] = []);
		let c = 0;
		for (let i = 0; i < cells.length; i++) {
			const cell = cells[i];
			const span = Math.min(MAX_COLUMNS, Math.max(1, cell.colspan ?? 1));
			const above = r > 0 ? grid[r - 1][c] : undefined;
			if (cell.joined && above && above.col === c) {
				// A wide cell goes on only when all of its columns do.
				let covered = span;
				let j = i;
				while (covered < above.width && cells[j + 1]?.joined)
					covered += Math.max(1, cells[++j].colspan ?? 1);
				if (covered === above.width) {
					above.height++;
					for (let k = 0; k < above.width; k++) line[c + k] = above;
					// Whatever a joined cell holds goes into the one it is part of.
					for (let k = i; k <= j; k++) above.cell.blocks.push(...cells[k].blocks);
					c += above.width;
					i = j;
					continue;
				}
			}
			const placed: Placed = { row: r, col: c, width: span, height: 1, cell };
			for (let k = 0; k < span; k++) line[c + k] = placed;
			c += span;
		}
		width = Math.max(width, c);
	});
	if (!width || !rows.length || width * rows.length > MAX_CELLS) return null;
	// A row whose every cell goes on from above has none of its own: it goes.
	const kept = grid
		.map((line, r) => ({ line, r }))
		.filter(({ line, r }) => {
			if (r === 0 || line.length < width) return true;
			for (const p of line) if (!p || p.row === r) return true;
			for (const p of new Set(line)) p!.height--;
			return false;
		});
	return {
		type: 'table',
		content: kept.map(({ line, r }) => {
			const content: JSONContent[] = [];
			const node = (cell: Cell, colspan: number, rowspan: number) =>
				content.push({
					type: cell.header ? 'tableHeader' : 'tableCell',
					attrs: { colspan, rowspan, colwidth: null, align: cell.align ?? null },
					content: orEmpty(cell.blocks)
				});
			for (let c = 0; c < width; c++) {
				const p = line[c];
				if (!p) node({ header: false, blocks: [] }, 1, 1);
				else if (p.row === r && p.col === c) node(p.cell, p.width, p.height);
			}
			return { type: 'tableRow', content };
		})
	};
}

/** How deep a node goes. */
export function depthOf(n: JSONContent, limit = 200): number {
	if (limit <= 0) return 1;
	let most = 0;
	for (const c of n.content ?? []) most = Math.max(most, depthOf(c, limit - 1));
	return most + 1;
}
