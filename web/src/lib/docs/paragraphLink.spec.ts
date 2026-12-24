import { getSchema } from '@tiptap/core';
import { afterEach, expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from './extensions';
import { headless, type Headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { markdownReader } from './ownMarkdown';
import { findParagraph, isParagraphHash, paragraphHash } from './paragraphLink';

const extensions = docExtensions();
const schema = getSchema(extensions);
const markdown = markdownReader(extensions);
const open: Headless[] = [];
afterEach(() => open.splice(0).forEach((h) => h.close()));
function noteOf(md: string, doc = new Y.Doc()) {
	if (md) new MarkdownCopy(doc, schema).write(markdown.parse(md));
	const h = headless(doc);
	open.push(h);
	return h;
}
function placeOf(h: Headless, words: string) {
	let at = 0;
	h.editor.state.doc.descendants((n, pos) => {
		if (!at && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words);
	});
	return at;
}
const said = (h: Headless, hash: string) => {
	const at = findParagraph(h.editor, hash);
	return at && h.editor.state.doc.textBetween(at.from, at.to);
};
const NOTE = '# Boats\n\nThe gull\n\n- One\n- Two\n\n> The tern\n\nThe gull';

it('names each paragraph, wherever it is, and finds it again', () => {
	const h = noteOf(NOTE);
	const before = Y.encodeStateAsUpdate(h.doc);
	for (const words of ['Boats', 'The gull', 'Two', 'The tern']) {
		const hash = paragraphHash(h.editor, placeOf(h, words))!;
		expect(isParagraphHash(hash)).toBe(true);
		expect(said(h, hash)).toBe(words);
	}
	expect(Y.encodeStateAsUpdate(h.doc)).toEqual(before);
});

it('finds it once its words are others and lines were put in before it, on another device too', () => {
	const h = noteOf(NOTE);
	const hash = paragraphHash(h.editor, placeOf(h, 'The tern'))!;
	h.editor.commands.setTextSelection(placeOf(h, 'The tern'));
	h.type('Look: ');
	h.editor.commands.insertContentAt(0, { type: 'paragraph' });
	expect(said(h, hash)).toBe('Look: The tern');
	const there = new Y.Doc();
	Y.applyUpdate(there, Y.encodeStateAsUpdate(h.doc));
	expect(said(noteOf('', there), hash)).toBe('Look: The tern');
});

it('finds the one with its words when it was made anew, and none when they are gone', () => {
	const hash = paragraphHash(noteOf(NOTE).editor, 12)!;
	expect(said(noteOf(NOTE), hash)).toBe('The gull');
	expect(said(noteOf('Nothing'), hash)).toBeNull();
	expect(said(noteOf(NOTE), 'p=zz')).toBeNull();
});
