// The editor's tie to a note's live document: Tiptap's Collaboration, with four faults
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
// And with an Enter, the editor notes for everyone where each letter of the note went. It
// takes for granted that a line's texts in the live document are those it shows, and they
// are not always: two people who begin in the same empty line at once each make a text in
// it, and a line that one person empties while another puts a line break or a picture in
// it holds an empty text beside that. The editor would then copy the second text once
// more, or fail and write nothing, wherever in the note the Enter was. So while there is
// such a line it notes nothing. All that costs is that somebody's cursor in the second half
// of a line that is cut in two may stay behind in the first.
//
// No line is given a text before there are words for it, though the two would then share
// it: the editor puts a line break or a picture in the place of an empty text, with what
// someone else is typing in it.
//
// And a block that breaks the editor's rules would be deleted with its words (fitting.ts).
import Collaboration from '@tiptap/extension-collaboration';
import { ySyncPluginKey, type ProsemirrorBinding } from '@tiptap/y-tiptap';
import { Plugin } from '@tiptap/pm/state';
import * as Y from 'yjs';
import { recordMoves } from '../livetext/moves';
import { keepFitting } from './fitting';
import { writingBy } from './undo';

/** Whether a line anywhere holds a text that is not shown as one: a second beside the first, or an empty one. */
function holdsUnshown(parent: Y.XmlFragment): boolean {
	const all = parent.toArray();
	return all.some((child, i) =>
		child instanceof Y.XmlText
			? all.length > 1 && (!child.length || all[i + 1] instanceof Y.XmlText)
			: child instanceof Y.XmlElement && holdsUnshown(child)
	);
}

export const LiveText = Collaboration.extend({
	addProseMirrorPlugins() {
		const plugins = this.parent?.() ?? [];
		const sync = plugins.find((p) => p.spec.key === ySyncPluginKey)!;
		const made = sync.spec.view!;
		const undo = (this.options.yUndoOptions as { undoManager?: Y.UndoManager } | undefined)
			?.undoManager;
		sync.spec.view = (view) => {
			const frag = ySyncPluginKey.getState(view.state)!.type as Y.XmlFragment;
			// Before the editor looks, at first and at each change.
			const stop = keepFitting(frag, view.state.schema, (origin) => origin === ySyncPluginKey);
			const { binding } = ySyncPluginKey.getState(view.state) as { binding: ProsemirrorBinding };
			const write = binding._prosemirrorChanged.bind(binding);
			binding._prosemirrorChanged = (...now) =>
				binding.doc.transact((tr) => {
					write(...now);
					recordMoves(frag, tr);
				}, ySyncPluginKey);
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
			const { binding, type } = was as {
				binding: { prosemirrorView: unknown };
				type: Y.XmlFragment;
			};
			if (!tr.docChanged || tr.getMeta(ySyncPluginKey) || !holdsUnshown(type)) return next();
			// With no view to look after it notes nothing.
			const view = binding.prosemirrorView;
			binding.prosemirrorView = null;
			try {
				return next();
			} finally {
				binding.prosemirrorView = view;
			}
		};
		const shown = new Plugin({
			// Not to refuse any: the one place where every change is seen before Tiptap acts on it.
			filterTransaction: (tr) => {
				if (tr.getMeta(ySyncPluginKey)) tr.setMeta('preventClearDocument', true);
				return true;
			}
		});
		return [...plugins, shown];
	}
});
