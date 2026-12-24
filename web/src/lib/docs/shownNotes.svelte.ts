// A note shown inside another: a link to it, alone in its paragraph, whose title says so:
//
//   [Harbor](/notes?note=<id> "Shown here")
//
// So the document has only a link: an app that doesn't know this shows that, the note is
// linked from the other as by any link, and the link takes its new name. In its place is a
// framed box with the note as it is now, only to be read there (ShownNote.svelte). The link
// itself shows while the cursor is at it.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { mount, unmount } from 'svelte';
import ShownNote from '../components/doc/ShownNote.svelte';
import { SHOWN, shownIn } from './shownIn';

/** How many deep notes are shown in one another; past that they are links. */
const DEEPEST = 3;

interface Options {
	ws: string;
	/** The note this is in, and those that it is shown in, from the outermost. */
	inside: string[];
}

const key = new PluginKey<boolean>('shownNotes');

/** What is drawn in place of the links. */
function draw(state: EditorState, isEditing: boolean, { ws, inside }: Options): DecorationSet {
	const marks: Decoration[] = [];
	const { from, to } = state.selection;
	state.doc.descendants((node, pos) => {
		if (!node.isTextblock) return true;
		const id = shownIn(node);
		if (!id) return false;
		const end = pos + node.nodeSize;
		// Selected with more around it, it stays as it is: only the cursor in it opens it.
		const isAt = isEditing && from > pos && to < end;
		if (!isAt) marks.push(Decoration.node(pos, end, { class: 'shown-note-link' }));
		marks.push(
			Decoration.widget(pos, (view, at) => box(view, at, ws, id, inside), {
				side: -1,
				key: `shown ${id}`,
				ignoreSelection: true,
				stopEvent: () => true,
				destroy: (el) => gone.get(el)?.()
			})
		);
		return false;
	});
	return DecorationSet.create(state.doc, marks);
}

const gone = new WeakMap<Node, () => void>();

function box(
	view: EditorView,
	at: () => number | undefined,
	ws: string,
	id: string,
	inside: string[]
): HTMLElement {
	const dom = document.createElement('div');
	dom.className = 'shown-note';
	dom.contentEditable = 'false';
	/** The paragraph with the link, where it is now. */
	const link = () => {
		const pos = at();
		const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
		return node && shownIn(node) === id ? { pos: pos!, node } : null;
	};
	const card = mount(ShownNote, {
		target: dom,
		props: {
			ws,
			noteId: id,
			inside,
			isLoop: inside.includes(id),
			isDeep: inside.length > DEEPEST,
			editable: view.editable,
			/** Leaves the link, as any other. */
			onlink: () => {
				const l = link();
				if (!l) return;
				const { tr } = view.state;
				l.node.forEach((child, offset) => {
					const mark = child.marks.find((m) => m.type.name === 'link' && m.attrs.title === SHOWN);
					const from = l.pos + 1 + offset;
					if (mark)
						tr.addMark(
							from,
							from + child.nodeSize,
							mark.type.create({ ...mark.attrs, title: null })
						);
				});
				tr.setSelection(TextSelection.create(tr.doc, l.pos + l.node.nodeSize - 1));
				view.dispatch(tr);
				view.focus();
			},
			onremove: () => {
				const l = link();
				if (!l) return;
				view.dispatch(view.state.tr.delete(l.pos, l.pos + l.node.nodeSize));
				view.focus();
			}
		}
	});
	gone.set(dom, () => void unmount(card));
	return dom;
}

export const ShownNotes = Extension.create<Options>({
	name: 'shownNotes',
	addOptions: () => ({ ws: '', inside: [] }),
	addProseMirrorPlugins() {
		const options = this.options;
		return [
			new Plugin<boolean>({
				key,
				state: {
					init: () => false,
					apply: (tr, had) => (tr.getMeta(key) as boolean | undefined) ?? had
				},
				props: {
					decorations: (state) => draw(state, key.getState(state)!, options),
					handleDOMEvents: {
						focus: (view) => {
							view.dispatch(view.state.tr.setMeta(key, view.editable));
							return false;
						},
						blur: (view) => {
							view.dispatch(view.state.tr.setMeta(key, false));
							return false;
						}
					}
				}
			})
		];
	}
});
