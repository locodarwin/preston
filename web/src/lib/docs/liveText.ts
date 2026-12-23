// The editor's tie to a note's live document: Tiptap's Collaboration, with three faults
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
// And a new line has no text in the live document until somebody writes in it. When two
// people did at once, each made one, and the line held two texts: the editor shows them as
// one, and makes them one by copying, which each side did, so letters were there twice or
// in another order. So who makes a line makes its text too, and there is only ever one.
// Where a line holds two all the same, as in a note from before that, the editor must not
// note where letters went with an Enter elsewhere: it would copy the second text then too.
import Collaboration from '@tiptap/extension-collaboration';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import * as Y from 'yjs';
import { fillLines } from './fillLines';

/** What the editor writes with, as far as it is needed here. */
interface Writes {
	_prosemirrorChanged: (doc: PMNode, plan?: unknown) => void;
}

/** Whether a line anywhere holds two texts. */
function holdsTwo(parent: Y.XmlFragment): boolean {
	let last: unknown = null;
	for (const child of parent.toArray()) {
		if (child instanceof Y.XmlText && last instanceof Y.XmlText) return true;
		if (child instanceof Y.XmlElement && holdsTwo(child)) return true;
		last = child;
	}
	return false;
}

export const LiveText = Collaboration.extend({
	addProseMirrorPlugins() {
		const plugins = this.parent?.() ?? [];
		const sync = plugins.find((p) => p.spec.key === ySyncPluginKey)!;
		const made = sync.spec.view!;
		sync.spec.view = (view) => {
			const own = made.call(sync, view);
			const frag = ySyncPluginKey.getState(view.state)!.type as Y.XmlFragment;
			const { binding } = ySyncPluginKey.getState(view.state)!;
			const writes = binding as unknown as Writes;
			const write = writes._prosemirrorChanged.bind(binding);
			// Called as part of the change it makes to the live document.
			writes._prosemirrorChanged = (now, plan) => {
				const { doc } = binding;
				const from = Y.getState(doc.store, doc.clientID);
				write(now, plan && holdsTwo(frag) ? null : plan);
				fillLines(doc, from, now.type.schema);
			};
			return {
				...own,
				update: (now, before) => {
					const { doc } = now.state;
					if (!frag.length && doc.childCount === 1 && doc.eq(doc.type.createAndFill()!)) return;
					own.update?.(now, before);
				}
			};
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
