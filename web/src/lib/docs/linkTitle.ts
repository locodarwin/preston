// A link pasted on its own gets the title of the page it leads to, for those who turned
// that on in Settings. The address goes in first, as any link does; the server reads the
// page's title (POST /link-titles, with the address and nothing else), and the title then
// takes the place of the address, unless somebody has changed that meanwhile. Undo puts the
// address back.
import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { api } from '../api/client';
import { preferences } from '../preferences.svelte';
import { imageAddress, offline } from '../uploads';
import { ownUndoStep } from './imageView';
import { Place } from './place';

/** The address a paste is and nothing else, when it leads to another site's page. */
export function linkAlone(text: string, here = globalThis.location?.origin): string | null {
	const t = text.trim();
	if (!/^https?:\/\/\S+$/i.test(t) || t.length > 2048 || imageAddress(t)) return null;
	try {
		return new URL(t).origin === here ? null : t;
	} catch {
		return null;
	}
}

/** The title at an address, or null for whatever reason: the address then stays as it is. */
async function titleAt(url: string): Promise<string | null> {
	try {
		const { data } = await api.POST('/link-titles', { body: { url } });
		return data?.title || null;
	} catch {
		return null;
	}
}

/** Puts a title in for the address that ends where the cursor is, once it is known. */
export async function nameLink(editor: Editor, address: string, ask = titleAt) {
	if (editor.isDestroyed) return;
	/** The link before a place, if it still is that address. */
	const linkAt = (at: number) => {
		const node = editor.state.doc.resolve(at).nodeBefore;
		const link = node?.marks.find((m) => m.type.name === 'link');
		return node?.text?.endsWith(address) && link ? node : null;
	};
	if (!linkAt(editor.state.selection.from)) return;
	const place = new Place(editor);
	try {
		const title = await ask(address);
		if (!title || editor.isDestroyed || !editor.isEditable) return;
		const { at } = place;
		const node = linkAt(at);
		if (!node) return;
		const tr = editor.state.tr.replaceWith(
			at - address.length,
			at,
			editor.schema.text(title, node.marks)
		);
		editor.view.dispatch(ownUndoStep(editor.state, tr));
	} finally {
		place.stop();
	}
}

export const LinkTitle = Extension.create({
	name: 'linkTitle',
	// Before Link, which may take the paste.
	priority: 1100,
	addProseMirrorPlugins() {
		const { editor } = this;
		return [
			new Plugin({
				key: new PluginKey('linkTitle'),
				props: {
					handlePaste(view, event) {
						const data = event.clipboardData;
						// Pasted on words, it is their link, and they stay.
						if (!data || !preferences.current.linkTitles || !view.state.selection.empty)
							return false;
						const address = data.getData('text/html')
							? null
							: linkAlone(data.getData('text/plain'));
						// Once it is in, as any paste goes in.
						if (address && !offline()) queueMicrotask(() => void nameLink(editor, address));
						return false;
					}
				}
			})
		];
	}
});
