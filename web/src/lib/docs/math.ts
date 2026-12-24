// Math in a line: LaTeX as code between two dollar signs, $`x^2`$, as GitHub and GitLab write
// it. The document has only that, so an app that doesn't know it shows the code. It is drawn
// in its place, and shows as it is written while the cursor is in its paragraph. A block of math is a code
// block in the language `math` (nodeviews.svelte.ts). KaTeX loads with the first there is.
import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { closeHistory } from '@tiptap/pm/history';
import { yUndoPluginKey } from '@tiptap/y-tiptap';

export interface InlineFormula {
	from: number;
	to: number;
	source: string;
}

/** The formulas in a document's lines. */
export function formulasIn(doc: PMNode): InlineFormula[] {
	const out: InlineFormula[] = [];
	doc.descendants((node, pos) => {
		if (!node.isTextblock) return true;
		if (node.type.spec.code) return false;
		// Code with different marks on its parts is in several pieces.
		let start = -1;
		let source = '';
		let before = '';
		node.forEach((child, offset) => {
			const isCode = child.isText && child.marks.some((m) => m.type.name === 'code');
			if (isCode) {
				if (start < 0) start = offset;
				source += child.text;
				return;
			}
			if (start >= 0 && before.endsWith('$') && child.isText && child.text!.startsWith('$'))
				out.push({ from: pos + start, to: pos + 2 + offset, source });
			start = -1;
			source = '';
			before = child.isText ? child.text! : '';
		});
		return false;
	});
	return out;
}

function widget(view: EditorView, source: string, at: () => number | undefined): HTMLElement {
	const el = document.createElement('span');
	el.className = 'math';
	el.contentEditable = 'false';
	el.textContent = source;
	void import('./mathDraw').then(
		({ drawMath, mathMistake }) => {
			try {
				el.replaceChildren(drawMath(source, false));
			} catch (e) {
				el.classList.add('wrong');
				el.title = mathMistake(e);
			}
		},
		// Not here yet and no connection: it stays as it is written.
		() => {}
	);
	el.addEventListener('mousedown', (e) => {
		const pos = at();
		if (!view.editable || e.button !== 0 || pos === undefined) return;
		e.preventDefault();
		const { state } = view;
		// In it, before the last $: past the widget is the first $, and then the source.
		view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos + 1 + source.length)));
		view.focus();
	});
	return el;
}

/** What was typed as $x^2$, before what comes after it. Prices are not: "$5 and $6", "$5-$6". */
const TYPED = /(?:^|[\s([{"'“‘—-])\$([^\s$`](?:[^$`]{0,300}[^\s$`\\])?)\$$/;

/** Makes math of what was just typed before the cursor, a step of its own to undo. */
function typedMath(view: EditorView): boolean {
	const { state } = view;
	const { $from, empty } = state.selection;
	const code = state.schema.marks.code;
	if (!empty || !code || $from.parent.type.spec.code || !$from.parent.isTextblock) return false;
	const m = TYPED.exec($from.parent.textBetween(0, $from.parentOffset, undefined, '\n'));
	if (!m) return false;
	const from = $from.pos - m[1].length - 1;
	const to = $from.pos - 1;
	if (state.doc.rangeHasMark(from - 1, $from.pos, code)) return false;
	yUndoPluginKey.getState(state)?.undoManager?.stopCapturing();
	const { tr } = state;
	tr.replaceWith(from, to, state.schema.text(state.doc.textBetween(from, to), [code.create()]));
	view.dispatch(closeHistory(tr).setStoredMarks([]).setMeta('preventAutolink', true));
	yUndoPluginKey.getState(view.state)?.undoManager?.stopCapturing();
	return true;
}

const key = new PluginKey<{ focused: boolean }>('inlineMath');

export function drawnMath(state: EditorState, isEditing: boolean): DecorationSet {
	const { $from, $to } = state.selection;
	const [first, last] = [$from.start(), $to.end()];
	const marks: Decoration[] = [];
	for (const f of formulasIn(state.doc)) {
		// In the whole paragraph: beside something hidden, browsers put what is typed elsewhere.
		if (isEditing && f.to >= first && f.from <= last) continue;
		marks.push(
			Decoration.widget(f.from, (view, at) => widget(view, f.source, at), {
				side: -1,
				key: `math ${f.source}`,
				ignoreSelection: true,
				marks: []
			}),
			Decoration.inline(f.from, f.to, { class: 'math-hidden' })
		);
	}
	return DecorationSet.create(state.doc, marks);
}

export const InlineMath = Extension.create({
	name: 'inlineMath',
	addProseMirrorPlugins: () => [
		new Plugin<{ focused: boolean }>({
			key,
			state: {
				init: () => ({ focused: false }),
				apply: (tr, had) => (tr.getMeta(key) as { focused: boolean } | undefined) ?? had
			},
			props: {
				decorations(state) {
					return drawnMath(state, key.getState(state)!.focused);
				},
				handleTextInput(view, _from, _to, text) {
					if (!/^[\s.,;:!?)\]}"'”’]$/.test(text) || !typedMath(view)) return false;
					// The browser would put it in the line as it was before.
					view.dispatch(view.state.tr.insertText(text));
					return true;
				},
				handleKeyDown(view, event) {
					if (event.key === 'Enter') typedMath(view);
					return false;
				},
				handleDOMEvents: {
					focus: (view) => {
						view.dispatch(view.state.tr.setMeta(key, { focused: view.editable }));
						return false;
					},
					blur: (view) => {
						view.dispatch(view.state.tr.setMeta(key, { focused: false }));
						return false;
					}
				}
			}
		})
	]
});
