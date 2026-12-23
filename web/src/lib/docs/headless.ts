// The notes' editor with no page to draw it on, for tests: the schema, the commands
// and the live document that people write with, driven by hand. Only tests import it.
import { Editor, type AnyExtension } from '@tiptap/core';
import { Markdown } from '@tiptap/markdown';
import type { EditorView } from '@tiptap/pm/view';
import type { PluginView } from '@tiptap/pm/state';
import { Marked, type marked } from 'marked';
import * as Y from 'yjs';
import { FRAGMENT } from '../sync/liveBody';
import { docExtensions } from './extensions';
import { LiveText } from './liveText';
import { noteUndo } from './undo';

export interface Headless {
	editor: Editor;
	doc: Y.Doc;
	undo: Y.UndoManager;
	/** Types as a keyboard does: "- " begins a list, and "**so**" is bold. */
	type: (text: string) => void;
	/** Presses a key, as "Enter" or "Mod-b"; false when the page would do the rest. */
	press: (key: string) => boolean;
	/** Hands an event to the editor's plugins, as "handlePaste"; false when none takes it. */
	send: (name: string, ...args: unknown[]) => boolean;
	/** The text, a line for each block of it. */
	text: () => string;
	close: () => void;
}

/** Some plugins listen to the window as they start: here, to one where nothing happens. */
function withWindow(run: () => void) {
	const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
	Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
	try {
		run();
	} finally {
		if (had) Object.defineProperty(globalThis, 'window', had);
		else Reflect.deleteProperty(globalThis, 'window');
	}
}

export function headless(
	doc: Y.Doc,
	extensions: AnyExtension[] = [],
	makeUndo: (frag: Y.XmlFragment) => Y.UndoManager = noteUndo
): Headless {
	const undo = makeUndo(doc.getXmlFragment(FRAGMENT));
	const editor = new Editor({
		element: null,
		// Words given as text are read as HTML, which takes a window.
		content: { type: 'doc', content: [{ type: 'paragraph' }] },
		extensions: [
			...docExtensions(),
			// A reader of its own: the package's shared one would keep every editor there was.
			Markdown.configure({ marked: new Marked() as unknown as typeof marked }),
			...extensions,
			LiveText.configure({
				document: doc,
				field: FRAGMENT,
				yUndoOptions: { undoManager: undo }
			})
		]
	});
	// What the page's own view of it would have added.
	editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
	// With no page it says it is gone, and can not be written in.
	Object.defineProperties(editor, {
		isEditable: { value: true },
		isDestroyed: { get: () => closed }
	});
	// Plugins are given a view of the state and nothing drawn.
	const view = {
		get state() {
			return editor.state;
		},
		get isDestroyed() {
			return closed;
		},
		dom: new EventTarget(),
		composing: false,
		editable: true,
		hasFocus: () => false,
		someProp: (name: string, run: (f: unknown) => unknown) => {
			for (const p of editor.state.plugins) {
				const f = (p.props as Record<string, unknown>)[name];
				const got = f && run(f);
				if (got) return got;
			}
		},
		dispatch: (tr: Parameters<EditorView['dispatch']>[0]) => editor.view.dispatch(tr)
	} as unknown as EditorView;
	let closed = false;
	let before = editor.state;
	const views: PluginView[] = [];
	editor.on('transaction', () => {
		const was = before;
		before = editor.state;
		for (const v of views) v.update?.(view, was);
	});
	withWindow(() => {
		for (const plugin of editor.state.plugins) {
			const made = plugin.spec.view?.(view);
			if (made) views.push(made);
		}
	});
	const handled = (name: string, ...args: unknown[]) =>
		editor.state.plugins.some((p) => {
			const f = (p.props as Record<string, unknown>)[name];
			return typeof f === 'function' && f.call(p, view, ...args) === true;
		});
	return {
		type: (text) => {
			for (const ch of text) {
				const { from, to } = editor.state.selection;
				if (
					!handled('handleTextInput', from, to, ch, () => editor.state.tr.insertText(ch, from, to))
				)
					editor.view.dispatch(editor.state.tr.insertText(ch, from, to));
			}
		},
		press: (keys) => {
			const held = keys.split('-');
			const key = held.pop()!;
			return handled('handleKeyDown', {
				key,
				keyCode: 0,
				ctrlKey: held.includes('Mod'),
				shiftKey: held.includes('Shift'),
				altKey: held.includes('Alt'),
				metaKey: false,
				preventDefault: () => {}
			});
		},
		send: handled,
		editor,
		doc,
		undo,
		text: () => editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', '*'),
		close: () => {
			closed = true;
			withWindow(() => {
				for (const v of views) v.destroy?.();
			});
		}
	};
}
