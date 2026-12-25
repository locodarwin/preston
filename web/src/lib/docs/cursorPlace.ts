// Two places where Firefox and the editor disagree on where the cursor is.
//
// What the app draws in a line of a note, such as the button that folds a heading: Firefox takes
// Home to the inside of it, and what is typed there goes nowhere. So a cursor that comes to be in
// one is put beside it, in the text.
//
// A click in a note without the focus: Firefox has moved its cursor there as the focus comes,
// before the editor has read it. What is drawn anew just then, as a formula is, had the editor
// put the cursor back where it was. So the editor is told first.
import { Extension } from '@tiptap/core';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

function putBeside(view: EditorView) {
	const { ownerDocument } = view.dom;
	// What is in one that has the focus itself, a box to type in say, is its own.
	if (view.composing || ownerDocument.activeElement !== view.dom) return;
	const selection = ownerDocument.getSelection();
	if (!selection?.anchorNode || !selection.focusNode) return;
	let isIn = false;
	const beside = (node: Node, offset: number): [Node, number] => {
		const el = node instanceof Element ? node : node.parentElement;
		const drawn = el?.closest('.ProseMirror-widget');
		if (!drawn || !view.dom.contains(drawn)) return [node, offset];
		isIn = true;
		const pos = view.posAtDOM(drawn, 0);
		const at = view.domAtPos(pos, view.state.doc.resolve(pos).parentOffset ? -1 : 1);
		return [at.node, at.offset];
	};
	const anchor = beside(selection.anchorNode, selection.anchorOffset);
	const focus = beside(selection.focusNode, selection.focusOffset);
	if (isIn) selection.setBaseAndExtent(...anchor, ...focus);
}

/** Has the editor's cursor where the browser's is. */
function takeClick(view: EditorView) {
	const selection = view.dom.ownerDocument.getSelection();
	if (!selection?.anchorNode || !selection.focusNode) return;
	if (!view.dom.contains(selection.anchorNode) || !view.dom.contains(selection.focusNode)) return;
	const { doc, selection: was, tr } = view.state;
	const at = (node: Node, offset: number) => doc.resolve(view.posAtDOM(node, offset));
	const now = TextSelection.between(
		at(selection.anchorNode, selection.anchorOffset),
		at(selection.focusNode, selection.focusOffset)
	);
	if (!now.eq(was)) view.dispatch(tr.setSelection(now));
}

export const CursorPlace = Extension.create({
	name: 'cursorPlace',
	// Before what draws anew as the focus comes.
	priority: 1000,
	addProseMirrorPlugins() {
		let isPressed = false;
		const plugin = new Plugin({
			props: {
				handleDOMEvents: {
					// The focus comes with the press that brings it, before anything else runs.
					mousedown: () => {
						isPressed = true;
						setTimeout(() => (isPressed = false));
						return false;
					},
					focus: (view) => {
						if (isPressed) takeClick(view);
						return false;
					},
					// A key pressed before the browser has told of the last one's move.
					keydown: (view) => (putBeside(view), false)
				}
			},
			view(view) {
				const { ownerDocument } = view.dom;
				const moved = () => putBeside(view);
				ownerDocument.addEventListener('selectionchange', moved);
				return { destroy: () => ownerDocument.removeEventListener('selectionchange', moved) };
			}
		});
		return [plugin];
	}
});
