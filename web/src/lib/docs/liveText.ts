// The editor's tie to a note's live document: Tiptap's Collaboration, with its faults
// put right.
//
// Undone back to nothing, a note has no paragraph, and the editor shows an empty one for
// the cursor to be in. The next click or arrow key would write that one into the note,
// outside of undo, and the words done again would come under it, with an empty line
// above that nobody made.
//
// And when all of a note was picked and there are no words in it after a change, Tiptap
// makes an empty paragraph of what is left. That is for a person who deletes everything.
// After an undo, or when somebody else empties a list, the editor would show a paragraph
// where the note has a list still, and write that in with the next letter typed.
//
// And what is written and drawn is done our own way (livetext/binding.ts), so that a line
// changed by one is no line made anew for another, who may be typing in it.
//
// And a block that breaks the editor's rules would be deleted with its words (fitting.ts).
import Collaboration from '@tiptap/extension-collaboration';
import { ySyncPluginKey, yUndoPluginKey, type ProsemirrorBinding } from '@tiptap/y-tiptap';
import { Plugin, type EditorState, type Transaction } from '@tiptap/pm/state';
import * as Y from 'yjs';
import { takeOver, type Ties } from '../livetext/binding';
import { keepFitting } from './fitting';
import { writingBy } from './undo';

/** Undo itself, which notes where letters went (undo.ts): the library would note all the note ever lost. */
const take =
	(way: 'undo' | 'redo') =>
	() =>
	({ tr, state, dispatch }: { tr: Transaction; state: EditorState; dispatch?: unknown }) => {
		tr.setMeta('preventDispatch', true);
		const { undoManager } = yUndoPluginKey.getState(state) as { undoManager: Y.UndoManager };
		if (!undoManager[`${way}Stack`].length) return false;
		if (dispatch) undoManager[way]();
		return true;
	};

const WithUndo = Collaboration.extend({
	addCommands() {
		return { undo: take('undo'), redo: take('redo') };
	}
});
export const LiveText = WithUndo.extend({
	addProseMirrorPlugins() {
		const plugins = this.parent?.() ?? [];
		const sync = plugins.find((p) => p.spec.key === ySyncPluginKey)!;
		const made = sync.spec.view!;
		const undo = (this.options.yUndoOptions as { undoManager?: Y.UndoManager } | undefined)
			?.undoManager;
		let ties: Ties | undefined;
		sync.spec.view = (view) => {
			const frag = ySyncPluginKey.getState(view.state)!.type as Y.XmlFragment;
			// Before the editor looks, at first and at each change.
			const stop = keepFitting(frag, view.state.schema, (origin) => origin === ySyncPluginKey);
			const { binding } = ySyncPluginKey.getState(view.state) as { binding: ProsemirrorBinding };
			ties = takeOver(binding, view);
			const own = made.call(sync, view);
			return {
				...own,
				destroy: () => {
					stop();
					own.destroy?.();
				},
				update: (now, before) => {
					const { doc } = now.state;
					if (!frag.length && doc.childCount === 1 && doc.eq(doc.type.createAndFill()!)) return;
					writingBy(undo, () => own.update?.(now, before));
				}
			};
		};
		const state = sync.spec.state!;
		const { apply } = state;
		state.apply = (tr, was, before, now) => {
			const next = () => apply.call(sync, tr, was, before, now);
			if (!tr.docChanged || tr.getMeta(ySyncPluginKey)) return next();
			ties?.heard(tr);
			const { binding } = was as { binding: { prosemirrorView: unknown } };
			// With no view to look after it notes nothing of its own: that is done as the line is
			// written (livetext/moves.ts).
			const view = binding.prosemirrorView;
			binding.prosemirrorView = null;
			try {
				return next();
			} finally {
				binding.prosemirrorView = view;
			}
		};
		const shown = new Plugin({
			props: {
				handleTextInput: (_view, _from, _to, text) => !!ties?.settle(text),
				handlePaste: () => {
					ties?.settle();
					return false;
				}
			},
			// Not to refuse any: the one place where every change is seen before Tiptap acts on it.
			filterTransaction: (tr) => {
				if (tr.getMeta(ySyncPluginKey)) tr.setMeta('preventClearDocument', true);
				return true;
			}
		});
		return [shown, ...plugins];
	}
});
