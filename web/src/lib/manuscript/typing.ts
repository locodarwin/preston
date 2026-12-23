// What typing does beyond putting the character in: smart typography, and
// taking it back. Undo or Backspace straight after gives the character as it
// was typed, once, and leaves the rest of what was written alone.
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { TextSelection } from '@tiptap/pm/state';
import type { Step } from '@tiptap/pm/transform';
import { typeset, type Typography } from './typography';

export interface Swap {
	tr: Transaction;
	/** How many steps came before the swap (taking out what was selected). */
	first: number;
	typed: string;
	/** Where the character went. */
	at: number;
}

/** The transaction for a typed character that becomes something else, or null. */
export function swapTyped(
	state: EditorState,
	from: number,
	to: number,
	typed: string,
	language: string,
	on: Typography,
	tr = state.tr
): Swap | null {
	if (typed.length !== 1) return null;
	const $from = tr.doc.resolve(from);
	const line = $from.parent;
	if (!line.isTextblock || line.type.spec.code || !$from.sameParent(tr.doc.resolve(to)))
		return null;
	const marks = state.storedMarks ?? $from.marks();
	if (marks.some((m) => m.type.spec.code)) return null;
	const before = line.textBetween(0, $from.parentOffset, undefined, '\ufffc');
	const edits = typeset(before, typed, language, on);
	if (!edits) return null;
	const start = $from.start();
	if (to > from) tr.delete(from, to);
	const first = tr.steps.length;
	for (const e of edits) {
		const text = state.schema.text(
			e.text,
			e.from === e.to ? marks : tr.doc.resolve(start + e.to).marks()
		);
		tr.replaceWith(start + e.from, start + e.to, text);
	}
	const shift = edits.reduce((n, e) => n + e.text.length - (e.to - e.from), 0);
	tr.setSelection(TextSelection.create(tr.doc, from + shift));
	if (state.storedMarks) tr.setStoredMarks(state.storedMarks);
	return { tr: tr.scrollIntoView(), first, typed, at: from };
}

export interface Undoable {
	/** The document and cursor straight after; anything else since, and it is too late. */
	state: EditorState;
	steps: Step[];
	typed: string;
	at: number;
}

export function undoable(swap: Swap, after: EditorState): Undoable {
	const steps: Step[] = [];
	for (let i = swap.tr.steps.length - 1; i >= swap.first; i--)
		steps.push(swap.tr.steps[i].invert(swap.tr.docs[i]));
	return { state: after, steps, typed: swap.typed, at: swap.at };
}

/** Puts back the character as it was typed; null when something else has happened since. */
export function unswap(state: EditorState, u: Undoable | null): Transaction | null {
	if (!u || state.doc !== u.state.doc || !state.selection.eq(u.state.selection)) return null;
	const tr = state.tr;
	for (const s of u.steps) tr.step(s);
	const marks = tr.doc.resolve(u.at).marks();
	tr.insert(u.at, state.schema.text(u.typed, marks));
	return tr.setSelection(TextSelection.create(tr.doc, u.at + u.typed.length)).scrollIntoView();
}
