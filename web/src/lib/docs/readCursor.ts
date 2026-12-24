// The browser moves its cursor at a key or a click and says so a moment later.
// Whatever ProseMirror does in that moment goes by the cursor it knew before,
// and drawing anything, if only someone else's cursor, puts the browser's back
// there: what is typed next lands in the wrong place, or a paragraph is split in
// the wrong one. So the cursor is read first, by this.
import { Extension } from '@tiptap/core';
import { Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { UndoManager, type Doc, type Transaction as Change } from 'yjs';

/** What reads the note for ProseMirror (prosemirror-view 1.42), which its types leave out. */
interface Observer {
	currentSelection: { eq(sel: unknown): boolean };
	pendingRecords(): unknown[];
	forceFlush(): void;
	flush(): void;
	handleDOMChange(from: number, to: number, ...change: unknown[]): void;
}
interface Inside {
	domObserver?: Observer;
	domSelectionRange(): Pick<Selection, 'anchorNode' | 'anchorOffset' | 'focusNode' | 'focusOffset'>;
	/** Whether it has heard that the focus came. */
	focused: boolean;
}

/** Not to be read: they are being read, or the editor reads them itself, or they just got the focus. */
const reading = new WeakSet<EditorView>();
const arriving = new WeakSet<EditorView>();
/** Being clicked in: the browser's cursor is where it was put. */
const pressed = new WeakSet<EditorView>();

/** Whether the browser's cursor is somewhere the editor has not heard of. */
function moved(view: EditorView): Observer | null {
	if (view.isDestroyed || reading.has(view) || arriving.has(view)) return null;
	if (view.composing || !view.hasFocus()) return null;
	const { domObserver: observer } = view as unknown as Inside;
	if (!observer) return null;
	const sel = (view as unknown as Inside).domSelectionRange();
	return sel.focusNode && !observer.currentSelection.eq(sel) ? observer : null;
}

/** Has the editor take the browser's cursor, and what was typed, as they are now. */
export function readCursor(view: EditorView): void {
	const observer = moved(view);
	if (!observer) return;
	reading.add(view);
	try {
		observer.forceFlush();
		observer.flush();
	} finally {
		reading.delete(view);
	}
}

/**
 * While the editor reads what the browser did to the note, the browser's cursor is where
 * that left it, and not to be taken. Chrome on Android divides a line itself, and the editor
 * makes an Enter of that, to be done where the cursor was before.
 *
 * What Chrome on Android deletes is read 20 ms later, and then the editor puts the cursor
 * there. One that was put in another line meanwhile stays where it was put.
 */
function leaveToEditor(view: EditorView) {
	const { domObserver: observer } = view as unknown as Inside;
	if (!observer || left.has(observer)) return;
	left.add(observer);
	const read = observer.handleDOMChange;
	observer.handleDOMChange = (from, to, ...change) => {
		const isOurs = reading.has(view);
		reading.add(view);
		try {
			const put = cursorBeside(view, from, to);
			read.call(observer, from, to, ...change);
			put?.();
		} finally {
			if (!isOurs) reading.delete(view);
		}
	};
}
const left = new WeakSet<Observer>();

/** The browser's cursor when it is in another line than the one that changed: puts it there again. */
function cursorBeside(view: EditorView, from: number, to: number): (() => void) | null {
	if (from < 0 || view.composing || !view.hasFocus()) return null;
	const { doc } = view.state;
	const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
	if (!$from.parent.isTextblock || !$from.sameParent($to)) return null;
	const { anchorNode, anchorOffset, focusNode, focusOffset } = (
		view as unknown as Inside
	).domSelectionRange();
	if (!anchorNode || !focusNode) return null;
	const line = view.nodeDOM($from.before());
	if (!line || line.contains(anchorNode) || line.contains(focusNode)) return null;
	return () => {
		if (view.isDestroyed || !view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return;
		const now = view.state.doc;
		const [anchor, head] = [
			now.resolve(view.posAtDOM(anchorNode, anchorOffset)),
			now.resolve(view.posAtDOM(focusNode, focusOffset))
		];
		if (!anchor.parent.isTextblock || !head.parent.isTextblock) return;
		view.dispatch(view.state.tr.setSelection(TextSelection.between(anchor, head)));
	};
}

/**
 * For a transaction made before the cursor was read, and about to be shown:
 * reads it, and has the transaction keep it. One that changes the text is left
 * alone, since it may be what is being read; so is one that moves the cursor.
 */
function keepCursor(view: EditorView, tr: Transaction): void {
	if (tr.docChanged || tr.selectionSet) return;
	const observer = moved(view);
	// With letters still to be read the text would no longer be the transaction's.
	if (!observer || observer.pendingRecords().length) return;
	const { doc } = view.state;
	readCursor(view);
	const { selection, storedMarks } = view.state;
	if (view.state.doc !== doc || selection.eq(tr.selection)) return;
	const marks = tr.storedMarksSet ? tr.storedMarks : storedMarks;
	tr.setSelection(selection);
	if (marks) tr.setStoredMarks(marks);
}

/**
 * Reads the cursor before each key's command and each change to how the text
 * is drawn. What changes the text from elsewhere calls readCursor itself, first,
 * unless it is Tiptap's Collaboration: then its document is given here.
 */
export const FreshCursor = Extension.create<{ document: Doc | null }, { stop?: () => void }>({
	name: 'freshCursor',
	// Before anything else hears of a key or the focus.
	priority: 2000,
	addOptions: () => ({ document: null }),
	addStorage: () => ({}),
	onBeforeCreate() {
		const { editor } = this;
		const { document: doc } = this.options;
		if (!doc) return;
		// Collaboration notes the cursor at this same event, and listens later than this.
		const changing = () => {
			const { origin } = (doc as unknown as { _transaction: Change })._transaction;
			// What the editor itself writes is known to it.
			if (origin === ySyncPluginKey || origin instanceof UndoManager) return;
			if (editor.isInitialized && moved(editor.view)?.pendingRecords().length === 0)
				readCursor(editor.view);
		};
		doc.on('beforeAllTransactions', changing);
		this.storage.stop = () => doc.off('beforeAllTransactions', changing);
	},
	onDestroy() {
		this.storage.stop?.();
	},
	dispatchTransaction({ transaction, next }) {
		keepCursor(this.editor.view, transaction);
		next(transaction);
	},
	addProseMirrorPlugins: () => [
		new Plugin({
			view(view) {
				leaveToEditor(view);
				return {};
			},
			props: {
				handleDOMEvents: {
					mousedown(view) {
						pressed.add(view);
						setTimeout(() => pressed.delete(view));
						return false;
					},
					keydown(view) {
						readCursor(view);
						return false;
					},
					focus(view) {
						// As the focus comes by a key or from the note around it, the browser's
						// cursor is wherever it likes, which in Firefox is where it was before
						// someone else's words came in. The editor puts its own there.
						arriving.add(view);
						queueMicrotask(() => {
							arriving.delete(view);
							if (!pressed.has(view) && !view.isDestroyed && view.hasFocus()) view.focus();
						});
						// ProseMirror does so once more 20 ms later, which would undo a key
						// pressed since. Reading the cursor just ahead of that is not enough: a
						// key can come between the two. So the editor is told here that it has
						// the focus, as it would tell itself, and then it sets no such timer.
						(view as unknown as Inside).focused = true;
						view.dom.classList.add('ProseMirror-focused');
						setTimeout(() => readCursor(view), 20);
						return false;
					}
				}
			}
		})
	]
});
