// The text of an imported section as the rows of a new live document, which is
// what the app keeps it as (sync/docs.ts). Loaded when an import is saved: it
// brings the editor's schema along.
import { getSchema, type JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { docExtensions } from '../../docs/extensions';
import { toBase64 } from '../../sync/docs';
import { FRAGMENT } from '../../sync/liveBody';

/** About how much text goes in one row, well inside what the server takes (syncer/docs.go). */
const ROW_TEXT = 500_000;

let schema: Schema | undefined;

const hasText = (n: JSONContent): boolean =>
	n.type !== 'doc' && n.type !== 'paragraph' ? true : (n.content ?? []).some(hasText);

/**
 * Points pictures and files that came with the import at where they are kept
 * now, and, in a bible, links between its pages at the pages (`pageAt`).
 */
export function pointed(
	node: JSONContent,
	places: ReadonlyMap<string, string>,
	pageAt: (path: string) => string | null = () => null
): JSONContent {
	const at = (v: unknown) => {
		if (typeof v !== 'string') return v;
		if (v.startsWith('import:')) return places.get(v.slice(7)) ?? null;
		return v.startsWith('import-page:') ? pageAt(v.slice(12)) : v;
	};
	const out = { ...node };
	if (node.type === 'image') {
		const src = at(node.attrs?.src);
		// One that could not be kept leaves its description.
		if (!src) return { type: 'text', text: `[${node.attrs?.alt || 'Picture'}]` };
		out.attrs = { ...node.attrs, src };
	}
	if (node.marks)
		out.marks = node.marks.flatMap((m) => {
			if (m.type !== 'link') return [m];
			const href = at(m.attrs?.href);
			return href ? [{ ...m, attrs: { ...m.attrs, href } }] : [];
		});
	if (node.content) out.content = node.content.map((c) => pointed(c, places, pageAt));
	return out;
}

/** The data of each row a section's text takes: none for one with no text. */
export function rowsOfText(body: JSONContent, rowText = ROW_TEXT): string[] {
	if (!hasText(body)) return [];
	schema ??= getSchema(docExtensions());
	const doc = new Y.Doc();
	const out: string[] = [];
	doc.on('update', (update: Uint8Array) => out.push(toBase64(update)));
	const fragment = doc.getXmlFragment(FRAGMENT);
	const blocks = body.content ?? [];
	for (let from = 0; from < blocks.length;) {
		let to = from;
		for (let size = 0; to < blocks.length && size < rowText; to++)
			size += JSON.stringify(blocks[to]).length;
		// Made in a document of its own, since making one fills a whole fragment.
		const apart = new Y.Doc();
		const part = prosemirrorJSONToYXmlFragment(
			schema,
			{ type: 'doc', content: blocks.slice(from, to) },
			apart.getXmlFragment(FRAGMENT)
		);
		fragment.push(part.toArray().map((n) => (n as Y.XmlElement).clone()));
		apart.destroy();
		from = to;
	}
	doc.destroy();
	return out;
}
