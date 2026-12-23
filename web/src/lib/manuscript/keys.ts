// Keys at the edges of a section, where the editor's own would join two or
// stop at the headings between them: moving over an edge, deleting at one, and
// anything done to a selection that goes over several.
import { Extension } from '@tiptap/core';
import {
	AllSelection,
	Plugin,
	Selection,
	TextSelection,
	type EditorState,
	type Transaction
} from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { dropPoint } from '@tiptap/pm/transform';
import { deleteAcross, spans } from './across';
import type { Manuscript } from './manuscript';
import { isBlank } from './schema';

/** Whether a place is where its section's text begins (-1) or ends (1). */
function atEdge(s: EditorState, pos: number, way: 1 | -1): boolean {
	const $pos = s.doc.resolve(pos);
	if (!$pos.depth) return false;
	const edge = s.doc.resolve(way < 0 ? $pos.start(1) : $pos.end(1));
	const end = Selection.findFrom(edge, -way as 1 | -1, true);
	return !!end && end.head === pos;
}

/** Whether a line is the first or last of its section. */
function inEdgeLine(s: EditorState, pos: number, way: 1 | -1): boolean {
	const $pos = s.doc.resolve(pos);
	if (!$pos.depth || !$pos.parent.isTextblock) return false;
	return atEdge(s, way < 0 ? $pos.start() : $pos.end(), way);
}

/** The nearest place for the cursor in the next section, or the one before. */
function over(s: EditorState, way: 1 | -1): number | null {
	const { $head } = s.selection;
	const edge = way < 0 ? $head.before(1) : $head.after(1);
	if (way < 0 ? edge <= 0 : edge >= s.doc.content.size) return null;
	return Selection.findFrom(s.doc.resolve(edge), way, true)?.head ?? null;
}

const select = (tr: Transaction, head: number, extend: boolean) =>
	tr.setSelection(TextSelection.create(tr.doc, extend ? tr.selection.anchor : head, head));

/** Left and right over an edge. */
function goAcross(view: EditorView, way: 1 | -1, extend: boolean): boolean {
	const s = view.state;
	if (!(s.selection instanceof TextSelection) || (!extend && !s.selection.empty)) return false;
	if (!atEdge(s, s.selection.head, way)) return false;
	const to = over(s, way);
	if (to === null) return false;
	view.dispatch(select(s.tr, to, extend).scrollIntoView());
	return true;
}

/** Up and down over an edge, keeping to the same place across the page. */
function goUpDown(view: EditorView, way: 1 | -1, extend: boolean): boolean {
	const s = view.state;
	if (!(s.selection instanceof TextSelection) || (!extend && !s.selection.empty)) return false;
	const { head } = s.selection;
	if (!inEdgeLine(s, head, way) || !view.endOfTextblock(way < 0 ? 'up' : 'down')) return false;
	const to = over(s, way);
	if (to === null) return false;
	const x = view.coordsAtPos(head).left;
	// Going there draws the section, and only then does its line have a place.
	view.dispatch(select(s.tr, to, extend).scrollIntoView());
	const line = view.coordsAtPos(to);
	const at = view.posAtCoords({ left: x, top: (line.top + line.bottom) / 2 });
	if (at && at.pos !== to) {
		const $at = view.state.doc.resolve(at.pos);
		if ($at.parent.isTextblock && inEdgeLine(view.state, at.pos, -way as 1 | -1))
			view.dispatch(select(view.state.tr, at.pos, extend));
	}
	return true;
}

/** Deletes a selection over several sections, if it is one. */
function clear(view: EditorView): boolean {
	const s = view.state;
	if (!spans(s) || !view.editable) return false;
	const { from, to } = s.selection;
	view.dispatch(deleteAcross(s.tr, from, to).scrollIntoView());
	return true;
}

export function keysExtension(book: Manuscript) {
	/** Backspace and Delete at a section's edge, where there is nothing of it left to delete. */
	const atTheEdge = (view: EditorView, way: 1 | -1): boolean => {
		const s = view.state;
		const { $head, empty } = s.selection;
		if (!empty || !atEdge(s, $head.pos, way)) return false;
		// A list, a heading or a quote first loses that, as anywhere.
		const plain = $head.depth === 2 && $head.parent.type.name === 'paragraph';
		if (way < 0 && !plain) return false;
		const section = $head.node(1);
		const id = String(section.attrs.id);
		const row = book.placed().find((p) => p.row.id === id);
		// An empty scene goes, as an empty line would. One with a title stays.
		if (
			way < 0 &&
			isBlank(section) &&
			row?.row.kind === 'scene' &&
			!row.row.title &&
			$head.before(1) > 0
		)
			book.structure.trash(id);
		return true;
	};

	return Extension.create({
		name: 'manuscriptKeys',
		priority: 2000,

		addKeyboardShortcuts() {
			const { view } = this.editor;
			const v = () => this.editor.view ?? view;
			const back = () => clear(v()) || book.unswap() || atTheEdge(v(), -1);
			const ahead = () => clear(v()) || atTheEdge(v(), 1);
			return {
				'Mod-z': () => (book.undo(), true),
				'Mod-y': () => (book.redo(), true),
				'Shift-Mod-z': () => (book.redo(), true),
				Backspace: back,
				'Mod-Backspace': back,
				'Alt-Backspace': back,
				'Shift-Backspace': back,
				Delete: ahead,
				'Mod-Delete': ahead,
				'Alt-Delete': ahead,
				Enter: () => {
					clear(v());
					const { $head, empty } = v().state.selection;
					// The editor's own would split the section at an empty line.
					if (empty && $head.depth === 2 && !$head.parent.content.size)
						return this.editor.commands.splitBlock();
					return false;
				},
				'Shift-Mod-Enter': () => book.structure.split() !== null,
				'Mod-a': () => {
					const { state } = v();
					const { $head, from, to } = state.selection;
					if (!$head.depth) return false;
					const first = Selection.findFrom(state.doc.resolve($head.start(1)), 1, true);
					const last = Selection.findFrom(state.doc.resolve($head.end(1)), -1, true);
					if (!first || !last) return false;
					// The scene first, then the book. An empty scene has nothing to choose.
					const whole = from <= first.from && to >= last.to;
					const sel = whole
						? TextSelection.between(
								Selection.atStart(state.doc).$from,
								Selection.atEnd(state.doc).$to
							)
						: TextSelection.create(state.doc, first.from, last.to);
					v().dispatch(state.tr.setSelection(sel));
					return true;
				},
				ArrowRight: () => goAcross(v(), 1, false),
				ArrowLeft: () => goAcross(v(), -1, false),
				ArrowDown: () => goUpDown(v(), 1, false),
				ArrowUp: () => goUpDown(v(), -1, false),
				'Shift-ArrowRight': () => goAcross(v(), 1, true),
				'Shift-ArrowLeft': () => goAcross(v(), -1, true),
				'Shift-ArrowDown': () => goUpDown(v(), 1, true),
				'Shift-ArrowUp': () => goUpDown(v(), -1, true)
			};
		},

		addProseMirrorPlugins() {
			return [
				new Plugin({
					// Nothing selects the book as an object, headings and all.
					appendTransaction: (_trs, _old, s) =>
						s.selection instanceof AllSelection && s.doc.childCount
							? s.tr.setSelection(
									TextSelection.between(Selection.atStart(s.doc).$from, Selection.atEnd(s.doc).$to)
								)
							: null,
					props: {
						handleTextInput: (view, from, to, text) => {
							if (spans(view.state)) {
								const tr = deleteAcross(view.state.tr, from, to);
								const at = tr.selection.from;
								tr.insertText(text, at);
								view.dispatch(tr.scrollIntoView());
								return true;
							}
							return book.typed(from, to, text);
						},
						handlePaste: (view, _event, slice) => {
							if (!spans(view.state) || !view.editable) return false;
							const { from, to } = view.state.selection;
							view.dispatch(
								deleteAcross(view.state.tr, from, to).replaceSelection(slice).scrollIntoView()
							);
							return true;
						},
						handleDrop: (view, event, slice, moved) => {
							if (!moved || !spans(view.state) || !view.editable) return false;
							const drop = view.posAtCoords({ left: event.clientX, top: event.clientY });
							const { from, to } = view.state.selection;
							if (!drop || (drop.pos >= from && drop.pos <= to)) return true;
							const tr = view.state.tr;
							const at = dropPoint(tr.doc, drop.pos, slice) ?? drop.pos;
							deleteAcross(tr, from, to);
							const pos = tr.mapping.map(at);
							tr.replaceRange(pos, pos, slice);
							tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(at, 1)), -1));
							view.dispatch(tr.scrollIntoView());
							view.focus();
							return true;
						},
						handleDOMEvents: {
							cut: (view, event) => {
								if (!spans(view.state) || !view.editable || !event.clipboardData) return false;
								const { dom, text } = view.serializeForClipboard(view.state.selection.content());
								event.preventDefault();
								event.clipboardData.clearData();
								event.clipboardData.setData('text/html', dom.innerHTML);
								event.clipboardData.setData('text/plain', text);
								return clear(view);
							},
							// A word composed over several sections takes their place.
							compositionstart: (view) => (clear(view), false),
							// What a phone's keyboard deletes comes with no key.
							beforeinput: (view, event) => {
								if (!event.inputType.startsWith('delete') || view.composing) return false;
								if (event.inputType === 'deleteByCut' || event.inputType === 'deleteByDrag')
									return false;
								const way = /Forward/.test(event.inputType) ? 1 : -1;
								if (!clear(view) && !(way < 0 && book.unswap()) && !atTheEdge(view, way))
									return false;
								event.preventDefault();
								return true;
							}
						}
					}
				})
			];
		}
	});
}
