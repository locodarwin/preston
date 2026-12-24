// Links to one paragraph of a note: #p=<what made it>.<its number>.<its words as a number>,
// after the note's address. The first two are what the live document names it by, which stays
// as its words are changed, and as others move around it. Nothing is written in the note for
// it. When it was made anew (an older text put back, an edit of the whole as Markdown), the
// one with the same words is meant.
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { numberOf } from './headingFolds';

const HASH = /^p=([0-9a-z]{1,11})\.([0-9a-z]{1,11})\.([0-9a-z]{1,7})$/;
export const isParagraphHash = (hash: string) => HASH.test(hash);

const words = (node: PMNode) => numberOf(node.textContent.trim().replace(/\s+/g, ' '));

function rootOf(editor: Editor): Y.XmlFragment | null {
	const binding = ySyncPluginKey.getState(editor.state)?.binding as
		{ type: Y.XmlFragment } | undefined;
	return binding?.type ?? null;
}

/** The hash of a link to the paragraph, heading or line of a list at a place in the text. */
export function paragraphHash(editor: Editor, pos: number): string | null {
	const root = rootOf(editor);
	const $at = editor.state.doc.resolve(pos);
	if (!root || !$at.depth || !$at.parent.isTextblock) return null;
	let el: Y.XmlFragment | Y.XmlElement = root;
	for (let d = 0; d < $at.depth; d++) {
		const child: unknown = el.get($at.index(d));
		if (!(child instanceof Y.XmlElement) || child.nodeName !== $at.node(d + 1).type.name)
			return null;
		el = child;
	}
	const id = el._item?.id;
	if (!id) return null;
	return `p=${id.client.toString(36)}.${id.clock.toString(36)}.${words($at.parent)}`;
}

/** The block of the live document that has a name, unless it is gone. */
function blockNamed(root: Y.XmlFragment, client: number, clock: number): Y.XmlElement | null {
	const store = root.doc?.store;
	if (!store || Y.getState(store, client) <= clock) return null;
	const item = Y.getItem(store, Y.createID(client, clock)) as Y.Item | Y.GC;
	if (!(item instanceof Y.Item) || item.deleted || item.id.clock !== clock) return null;
	const type = (item.content as { type?: unknown }).type;
	return type instanceof Y.XmlElement ? type : null;
}

/** Where the paragraph is that a hash names, or null when it is no longer there. */
export function findParagraph(editor: Editor, hash: string): { from: number; to: number } | null {
	const m = HASH.exec(hash);
	const root = rootOf(editor);
	if (!m || !root) return null;
	const { doc } = editor.state;
	const span = (pos: number, node: PMNode) => ({ from: pos + 1, to: pos + 1 + node.content.size });
	const path: number[] = [];
	let el = blockNamed(root, parseInt(m[1], 36), parseInt(m[2], 36));
	while (el) {
		const parent: unknown = el.parent;
		if (!(parent instanceof Y.XmlFragment)) break;
		path.unshift(parent.toArray().indexOf(el));
		if (parent === root) {
			let node: PMNode = doc;
			let pos = -1;
			for (const i of path) {
				const child: PMNode | null = i >= 0 ? node.maybeChild(i) : null;
				if (!child) return null;
				pos++;
				for (let n = 0; n < i; n++) pos += node.child(n).nodeSize;
				node = child;
			}
			if (node.isTextblock) return span(pos, node);
			break;
		}
		el = parent instanceof Y.XmlElement ? parent : null;
	}
	let found: { from: number; to: number } | null = null;
	doc.descendants((node, pos) => {
		if (!found && node.isTextblock && node.content.size && words(node) === m[3])
			found = span(pos, node);
		return !found && !node.isTextblock;
	});
	return found;
}
