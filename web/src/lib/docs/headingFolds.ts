// Folding away the text under a heading: all of it up to the next heading of that size or a
// larger one. The document never holds it. Which are folded is remembered on the device
// (noteDevice.svelte.ts), without any of the note's words. Only headings that stand in the
// note itself fold, and not those in a column, a box or a foldable section.
//
// What comes to be under the cursor, or is gone to (a match, a comment, a link to a heading),
// is never left folded away.
import { Extension, type Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { OPEN_FOLD } from './folds';

interface Heading {
	pos: number;
	/** Where the text under it begins, and where it ends: the same place when there is none. */
	from: number;
	to: number;
	/** What it is remembered by: its words as a number, and how many before it say the same. */
	key: string;
}

/** A number for some words, which doesn't give them away (FNV-1a). */
export function numberOf(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
	return (h >>> 0).toString(36);
}

/** The headings that can fold, from the first. */
export function headingsIn(doc: PMNode): Heading[] {
	const out: (Heading & { level: number })[] = [];
	const open: (Heading & { level: number })[] = [];
	const said = new Map<string, number>();
	doc.forEach((node, pos) => {
		if (node.type.name !== 'heading') return;
		const level = Number(node.attrs.level) || 1;
		while (open.length && open.at(-1)!.level >= level) open.pop()!.to = pos;
		const words = numberOf(node.textContent.trim());
		const nth = said.get(words) ?? 0;
		said.set(words, nth + 1);
		const end = pos + node.nodeSize;
		const h = { pos, from: end, to: doc.content.size, key: `${words}.${nth}`, level };
		open.push(h);
		out.push(h);
	});
	return out;
}

interface Folds {
	/** The headings that are folded. */
	folded: Heading[];
	/** Those remembered, until there is a text to find them in. */
	waiting: string[] | null;
	drawn: DecorationSet;
}
const key = new PluginKey<Folds>('headingFolds');

const CHEVRON =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

function button(view: EditorView, isFolded: boolean, at: () => number | undefined): HTMLElement {
	const b = document.createElement('button');
	b.type = 'button';
	b.className = 'heading-toggle';
	b.contentEditable = 'false';
	b.innerHTML = CHEVRON;
	b.title = isFolded ? 'Show the text under this heading' : 'Fold the text under this heading';
	b.setAttribute('aria-label', b.title);
	b.setAttribute('aria-expanded', String(!isFolded));
	// In a text that is written in it is reached by its key.
	b.tabIndex = view.editable ? -1 : 0;
	b.addEventListener('mousedown', (e) => e.preventDefault());
	b.addEventListener('click', (e) => {
		e.preventDefault();
		const pos = at();
		if (pos !== undefined) toggle(view, pos - 1);
	});
	return b;
}

function draw(doc: PMNode, headings: Heading[], folded: Heading[]): DecorationSet {
	const marks: Decoration[] = [];
	const isFolded = new Set(folded.map((h) => h.pos));
	for (const h of headings) {
		if (h.from >= h.to) continue;
		const is = isFolded.has(h.pos);
		marks.push(
			Decoration.node(h.pos, h.from, { class: is ? 'can-fold is-folded' : 'can-fold' }),
			Decoration.widget(h.pos + 1, (view, at) => button(view, is, at), {
				side: -1,
				key: is ? 'folded' : 'unfolded',
				ignoreSelection: true,
				stopEvent: () => true
			})
		);
	}
	let until = 0;
	for (const h of folded) {
		if (h.from < until) continue;
		until = h.to;
		let pos = h.from;
		while (pos < h.to) {
			const size = doc.nodeAt(pos)!.nodeSize;
			marks.push(Decoration.node(pos, pos + size, { class: 'folded-away' }));
			pos += size;
		}
	}
	return DecorationSet.create(doc, marks);
}

/** Which headings of a changed text are those that were folded. */
function carry(tr: Transaction, had: Heading[], now: Heading[]): Heading[] {
	// What comes from elsewhere is put in as a whole new text: a heading is then told by its
	// words, and one that has others by its place among the rest.
	if (tr.getMeta(ySyncPluginKey)) {
		const before = headingsIn(tr.before);
		return had.flatMap(
			(h) =>
				now.find((n) => n.key === h.key) ??
				(now.length === before.length ? now[before.findIndex((b) => b.pos === h.pos)] : null) ??
				[]
		);
	}
	return had.flatMap((h) => {
		const { pos, deleted } = tr.mapping.mapResult(h.pos + 1, -1);
		return (!deleted && now.find((n) => n.pos === pos - 1)) || [];
	});
}

const isFromElsewhere = (tr: Transaction) => {
	const by = tr.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined;
	return !!by && !by.isUndoRedoOperation;
};

/** Whether a place is in what a heading folds away. */
const hides = (h: Heading, pos: number) => pos >= h.from && pos < h.to;

const fold = (tr: Transaction, folded: number[]) => tr.setMeta(key, folded);

/** Folds the text under a heading away, or shows it. The cursor doesn't stay in it. */
function toggle(view: EditorView, pos: number) {
	const { state } = view;
	const h = headingsIn(state.doc).find((x) => x.pos === pos);
	if (!h) return;
	const had = key.getState(state)!.folded.map((x) => x.pos);
	const { tr } = state;
	const is = had.includes(pos);
	if (!is && hides(h, state.selection.head))
		tr.setSelection(TextSelection.create(state.doc, h.from - 1));
	view.dispatch(fold(tr, is ? had.filter((p) => p !== pos) : [...had, pos]));
}

/** Folds or shows the text under the heading that the cursor is at or under; false with none. */
export function foldHere(editor: Editor): boolean {
	const at = editor.state.selection.head;
	const h = headingsIn(editor.state.doc).findLast((x) => at >= x.pos && at < x.to && x.from < x.to);
	if (h) toggle(editor.view, h.pos);
	return !!h;
}

export const HeadingFolds = Extension.create<{
	/** The headings remembered as folded, by their keys. */
	remembered: string[];
	keep: (folded: string[]) => void;
}>({
	name: 'headingFolds',
	addOptions: () => ({ remembered: [], keep: () => {} }),
	addProseMirrorPlugins() {
		const { remembered, keep } = this.options;
		return [
			new Plugin<Folds>({
				key,
				state: {
					init: (_, { doc }) => ({
						folded: [],
						waiting: remembered.length ? remembered : null,
						drawn: draw(doc, headingsIn(doc), [])
					}),
					apply(tr, had) {
						const asked = tr.getMeta(key) as number[] | undefined;
						if (!tr.docChanged && !asked && (!tr.selectionSet || !had.folded.length)) return had;
						const now = headingsIn(tr.doc);
						let { folded, waiting } = had;
						if (tr.docChanged) folded = carry(tr, folded, now);
						if (asked) folded = now.filter((h) => asked.includes(h.pos));
						if (waiting && tr.doc.textContent) {
							folded = now.filter((h) => waiting!.includes(h.key));
							waiting = null;
						} else if ((tr.selectionSet || tr.docChanged) && !isFromElsewhere(tr))
							folded = folded.filter((h) => !hides(h, tr.selection.head));
						return { folded, waiting, drawn: draw(tr.doc, now, folded) };
					}
				},
				view: () => ({
					update(view, before) {
						const [was, is] = [key.getState(before)!, key.getState(view.state)!];
						if (was === is || was.waiting) return;
						const said = (f: Folds) => f.folded.map((h) => h.key).join();
						if (said(was) !== said(is)) keep(is.folded.map((h) => h.key));
					}
				}),
				props: {
					decorations: (state) => key.getState(state)!.drawn,
					handleDOMEvents: {
						[OPEN_FOLD]: (view: EditorView, e: Event) => {
							const at = view.posAtDOM(e.target as Node, 0);
							const { folded } = key.getState(view.state)!;
							const left = folded.filter((h) => !hides(h, at)).map((h) => h.pos);
							if (left.length < folded.length) view.dispatch(fold(view.state.tr, left));
							return false;
						}
					}
				}
			})
		];
	}
});
