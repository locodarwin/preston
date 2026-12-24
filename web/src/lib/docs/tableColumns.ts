// Sorting a table by a column, and adding a column up. Loaded when first asked for.
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Selection, type Transaction } from '@tiptap/pm/state';
import { asOneStep } from './oneStep';

interface Here {
	table: PMNode;
	/** Where the table is. */
	pos: number;
	column: number;
}

/** The table the cursor is in, and the column. */
function here(editor: Editor): Here | null {
	const { $from } = editor.state.selection;
	for (let d = $from.depth; d > 0; d--)
		if ($from.node(d).type.name === 'table')
			return $from.depth > d
				? { table: $from.node(d), pos: $from.before(d), column: $from.index(d + 1) }
				: null;
	return null;
}

const cellOf = (row: PMNode, column: number) => row.maybeChild(column)?.textContent.trim() ?? '';
const isTotal = (row: PMNode) => /^total\b/i.test(cellOf(row, 0));

/** A table's own rows: without those of headings on top, and the one under them that adds up. */
function rowsOf(table: PMNode): { first: number; rows: PMNode[] } {
	const all = Array.from({ length: table.childCount }, (_, i) => table.child(i));
	const isHead = (r: PMNode) =>
		r.childCount > 0 && r.children.every((c) => c.type.name === 'tableHeader');
	let first = 0;
	while (first < all.length && isHead(all[first])) first++;
	const end = all.length > first + 1 && isTotal(all.at(-1)!) ? -1 : undefined;
	return { first, rows: all.slice(first, end) };
}

/** Cells that go over several rows or columns have no row of their own to go with. */
const isPlain = (table: PMNode) =>
	table.children.every((r) =>
		r.children.every((c) => (c.attrs.rowspan ?? 1) === 1 && (c.attrs.colspan ?? 1) === 1)
	);

interface Amount {
	/** The number without its point: 1250 for 12.50. */
	digits: bigint;
	decimals: number;
	before: string;
	after: string;
	commas: boolean;
}

/** A cell that says a number, with a sign of money or a unit around it. */
export function amountIn(text: string): Amount | null {
	const m =
		/^([-−+]?)\s*(\p{Sc}?)\s*([-−]?)(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?\s*(%|\p{Sc}|\p{L}{1,3})?$/u.exec(
			text.trim()
		);
	if (!m || (!m[4] && !m[5])) return null;
	const [, sign, before, inner, whole = '0', part = '', after = ''] = m;
	if (sign && inner) return null;
	const digits = BigInt(whole.replaceAll(',', '') + part);
	const isLess = /[-−]/.test(sign + inner);
	return {
		digits: isLess ? -digits : digits,
		decimals: part.length,
		before,
		after,
		commas: whole.includes(',')
	};
}

/** What cells add up to, written as they are, and how many of them say no number. */
export function addUp(cells: string[]): { sum: string; left: number } | null {
	const said = cells.filter((c) => c.trim());
	const found = said.map(amountIn).filter((a) => a !== null);
	if (!found.length) return null;
	const places = Math.max(...found.map((a) => a.decimals));
	let total = 0n;
	for (const a of found) total += a.digits * 10n ** BigInt(places - a.decimals);
	const digits = String(total < 0n ? -total : total).padStart(places + 1, '0');
	let whole = digits.slice(0, digits.length - places);
	if (found.some((a) => a.commas)) whole = whole.replace(/\B(?=(\d{3})+$)/g, ',');
	const same = (key: 'before' | 'after') =>
		found.every((a) => a[key] === found[0][key]) ? found[0][key] : '';
	const after = same('after');
	const space = /^\p{L}/u.test(after) ? ' ' : '';
	return {
		sum: `${total < 0n ? '-' : ''}${same('before')}${whole}${places ? `.${digits.slice(-places)}` : ''}${space}${after}`,
		left: said.length - found.length
	};
}

const words = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const value = (a: Amount) => Number(a.digits) / 10 ** a.decimals;

/** The order rows go in by what a column says: numbers by their size, words by the alphabet, and empty cells last. */
export function orderOf(cells: string[], isDown: boolean): number[] {
	const amounts = cells.map((c) => (c ? amountIn(c) : null));
	const isNumbers = cells.every((c, i) => !c || amounts[i]);
	const by = (a: number, b: number) =>
		isNumbers ? value(amounts[a]!) - value(amounts[b]!) : words.compare(cells[a], cells[b]);
	return cells
		.map((_, i) => i)
		.sort((a, b) => {
			if (!cells[a] || !cells[b]) return Number(!cells[a]) - Number(!cells[b]);
			return isDown ? by(b, a) : by(a, b);
		});
}

/** The most of them that are in order already, which can stay where they are. */
function staying(order: number[]): Set<number> {
	const tails: number[] = [];
	const before: number[] = [];
	order.forEach((n, i) => {
		let [lo, hi] = [0, tails.length];
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (order[tails[mid]] < n) lo = mid + 1;
			else hi = mid;
		}
		before[i] = lo ? tails[lo - 1] : -1;
		tails[lo] = i;
	});
	const out = new Set<number>();
	for (let i = tails.at(-1) ?? -1; i >= 0; i = before[i]) out.add(order[i]);
	return out;
}

export type Sorted = 'sorted' | 'as it was' | 'merged' | null;

/**
 * Sorts the table the cursor is in by its column, as one step of undo. As few rows move as
 * can: each goes in at its new place before it is taken from its old one, a change of its own,
 * so that what stays keeps its comments and what somebody else is typing in it.
 */
export function sortTable(editor: Editor, isDown: boolean): Sorted {
	const at = here(editor);
	if (!at || !editor.isEditable) return null;
	if (!isPlain(at.table)) return 'merged';
	const { first, rows } = rowsOf(at.table);
	const order = orderOf(
		rows.map((r) => cellOf(r, at.column)),
		isDown
	);
	if (order.every((n, i) => n === i)) return 'as it was';
	const stays = staying(order);
	const { $from } = editor.state.selection;
	const mine = $from.index($from.doc.resolve(at.pos + 1).depth) - first;
	return asOneStep(editor, () => {
		/** The rows as they are now, by the number each had. */
		const now = rows.map((_, i) => i);
		const start = (i: number) => {
			const table = editor.state.doc.nodeAt(at.pos)!;
			let pos = at.pos + 1;
			for (let r = 0; r < first + i; r++) pos += table.child(r).nodeSize;
			return pos;
		};
		const send = (tr: Transaction) => editor.view.dispatch(tr.setMeta('preventAutolink', true));
		order.forEach((n, i) => {
			if (stays.has(n)) return;
			// After the one that comes before it, which is in its place by now.
			const to = i ? now.indexOf(order[i - 1]) + 1 : 0;
			const from = now.indexOf(n);
			if (from === to) return;
			const row = editor.state.doc.nodeAt(start(from))!;
			send(editor.state.tr.insert(start(to), row));
			const old = start(from >= to ? from + 1 : from);
			send(editor.state.tr.delete(old, old + row.nodeSize));
			now.splice(from, 1);
			now.splice(from < to ? to - 1 : to, 0, n);
		});
		const cell = start(Math.max(0, mine < 0 ? 0 : now.indexOf(mine)));
		const row = editor.state.doc.nodeAt(cell)!;
		let pos = cell + 1;
		for (let c = 0; c < Math.min(at.column, row.childCount - 1); c++) pos += row.child(c).nodeSize;
		editor.view.dispatch(
			editor.state.tr.setSelection(Selection.near(editor.state.doc.resolve(pos + 1)))
		);
		return 'sorted';
	});
}

/**
 * Adds up the column the cursor is in and writes it in a last row named Total, made the first
 * time, as one step of undo. Null when no cell says a number.
 */
export function totalColumn(editor: Editor): { sum: string; left: number } | 'merged' | null {
	const at = here(editor);
	if (!at || !editor.isEditable) return null;
	if (!isPlain(at.table)) return 'merged';
	const { rows } = rowsOf(at.table);
	const total = addUp(rows.map((r) => cellOf(r, at.column)));
	if (!total) return null;
	const { schema } = editor.state;
	const said = (text: string) =>
		schema.nodes.paragraph.create(null, text ? schema.text(text) : null);
	const { tr } = editor.state;
	const last = at.table.lastChild!;
	const end = at.pos + at.table.nodeSize - 1;
	const written = at.column ? total.sum : `Total ${total.sum}`;
	if (rows.at(-1) !== last && isTotal(last)) {
		let pos = end - last.nodeSize + 1;
		for (let c = 0; c < at.column; c++) pos += last.child(c).nodeSize;
		const cell = last.child(at.column);
		if (cell.textContent !== written)
			tr.replaceWith(pos + 1, pos + 1 + cell.content.size, said(written));
	} else {
		const cells = last.children.map((c, i) =>
			schema.nodes.tableCell.create(
				{ align: c.attrs.align ?? null },
				said(i === at.column ? written : i ? '' : 'Total')
			)
		);
		tr.insert(end, schema.nodes.tableRow.create(null, cells));
	}
	if (tr.docChanged) asOneStep(editor, () => editor.view.dispatch(tr));
	return total;
}
