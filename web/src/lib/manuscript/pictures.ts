// Pictures in the book's text: files pasted or dropped go in where the cursor
// or the pointer is, as one step of undo, each with a line after it. Keeping
// them is the page's to do (sync/book/pictures.ts); here is only the editor's
// part, and how one that is still on its way up is shown.
import { Extension, type NodeViewRenderer } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import type { EditorView, NodeView } from '@tiptap/pm/view';
import { putImageLines, type NewImage } from '../docs/imageLines';
import { imageView } from '../docs/imageView';

export interface PictureOptions {
	/** Keeps the files among these that are pictures, and says where each is. */
	keep: (files: File[]) => Promise<NewImage[]>;
	/** Called just before a picture goes in, so that it is a step of undo of its own. */
	before: () => void;
}

/** Whether what is pasted is its files: a document's words come with a picture of them too. */
export function pastesFiles(data: DataTransfer): boolean {
	if (!data.files.length) return false;
	const text = data.getData('text/plain').trim();
	return !text || /<img[\s>]/i.test(data.getData('text/html'));
}

export const PictureInput = Extension.create<PictureOptions>({
	name: 'pictureInput',
	// Before the clipboard's words are looked at.
	priority: 1100,
	addOptions() {
		return { keep: async () => [], before: () => {} };
	},
	addProseMirrorPlugins() {
		const { editor, options } = this;
		const put = async (view: EditorView, files: File[], pos: number, instead: boolean) => {
			// Someone may go on typing while the picture is read.
			let at = pos;
			let { from, to } = view.state.selection;
			let same = true;
			const moved = ({ transaction: tr }: { transaction: Transaction }) => {
				at = tr.mapping.map(at, -1);
				[from, to] = [tr.mapping.map(from, -1), tr.mapping.map(to, -1)];
				same &&= tr.selection.from === from && tr.selection.to === to;
			};
			editor.on('transaction', moved);
			let images: NewImage[];
			try {
				images = await options.keep(files);
			} finally {
				editor.off('transaction', moved);
			}
			if (editor.isDestroyed || !editor.isEditable || !images.length) return;
			options.before();
			const tr = view.state.tr;
			if (instead && same && from !== to) {
				tr.deleteSelection();
				at = tr.selection.from;
			}
			const caret = putImageLines(tr, at, images);
			if (caret === null) return;
			if (same) tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView();
			view.dispatch(tr);
			options.before();
		};
		return [
			new Plugin({
				props: {
					handlePaste(view, event) {
						const data = event.clipboardData;
						if (!data || !view.editable || !pastesFiles(data)) return false;
						event.preventDefault();
						void put(view, [...data.files], view.state.selection.from, true);
						return true;
					},
					handleDrop(view, event, _slice, moved) {
						const files = [...(event.dataTransfer?.files ?? [])];
						if (moved || !files.length) return false;
						// A file dropped where none can go would open in place of the app.
						event.preventDefault();
						if (!view.editable) return true;
						const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
						void put(view, files, at ?? view.state.selection.from, false);
						return true;
					}
				}
			})
		];
	}
});

/** How often a picture that would not load is asked for again before it is left. */
const TRIES = 5;

export interface PictureSource {
	/** An address on this device for a picture that waits to be sent, or null. */
	waiting: (src: string) => string | null;
	/**
	 * Calls back once the server has a picture and can be asked, which may be
	 * at once: its words can come from another device before it does. Returns
	 * how to stop.
	 */
	whenThere?: (src: string, there: () => void) => () => void;
}

/** An image as everywhere else in the app, from this device while it waits to be sent. */
export function pictureView({ waiting, whenThere }: PictureSource): NodeViewRenderer {
	return (props) => {
		const view = imageView(props) as NodeView & { dom: HTMLElement };
		// Held on to: it is out of the page while the image is drawn as a link.
		const img = view.dom.querySelector('img') ?? document.createElement('img');
		let src = '';
		let tries = 0;
		let stop: (() => void) | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const rest = () => {
			stop?.();
			clearTimeout(timer);
			stop = undefined;
		};
		const show = (now: unknown) => {
			if (src !== String(now ?? '')) {
				src = String(now ?? '');
				tries = 0;
				rest();
			}
			const url = waiting(src);
			if (url && img.src !== url) img.src = url;
		};
		const failed = () => {
			if (!whenThere || waiting(src) || !img.getAttribute('src')) return;
			rest();
			stop = whenThere(src, () => {
				rest();
				if (tries >= TRIES) return;
				timer = setTimeout(() => img.setAttribute('src', img.src), 200 * 3 ** tries++);
			});
		};
		img.addEventListener('error', failed);
		show(props.node.attrs.src);
		const update = view.update?.bind(view);
		view.update = (node, ...more) => {
			const took = update?.(node, ...more) ?? false;
			if (took) show(node.attrs.src);
			return took;
		};
		const destroy = view.destroy?.bind(view);
		view.destroy = () => {
			img.removeEventListener('error', failed);
			rest();
			destroy?.();
		};
		return view;
	};
}
