import { getSchema } from '@tiptap/core';
import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from './extensions';
import { headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { markdownReader } from './ownMarkdown';
import { isSpoken, paragraphsOf, SPOKEN, spokenBlock } from './spoken';

it('makes paragraphs of what a server gives', () => {
	expect(paragraphsOf(' Call the dentist.\n Then\n rest. ')).toEqual([
		'Call the dentist. Then rest.'
	]);
	expect(paragraphsOf('One.\n\nTwo.')).toEqual(['One.', 'Two.']);
	const long = paragraphsOf('It rained and rained, all day long. '.repeat(40));
	expect(long.length).toBe(4);
	expect(long.every((p) => p.length <= 500 && p.endsWith('long.'))).toBe(true);
	expect(paragraphsOf('雨が降った。寒い。')).toEqual(['雨が降った。寒い。']);
	expect(paragraphsOf('words '.repeat(300))).toHaveLength(1);
	expect(paragraphsOf(' \n ')).toEqual([]);
});

it('is a closed section with the words as they are, also in Markdown', () => {
	const extensions = docExtensions();
	const schema = getSchema(extensions);
	const said = 'Buy <b>nails</b> and *glue*, ![x](https://example.net/x.png).';
	const block = schema.nodeFromJSON(spokenBlock(said));
	block.check();
	expect(isSpoken(block)).toBe(true);
	const doc = new Y.Doc();
	new MarkdownCopy(doc, schema).write({ type: 'doc', content: [block.toJSON()] });
	const h = headless(doc);
	const md = h.editor.getMarkdown();
	expect(md).toMatch(new RegExp(`^<details>\n<summary>${SPOKEN}</summary>`));
	h.close();
	const back = schema.nodeFromJSON(markdownReader(extensions).parse(md));
	expect(isSpoken(back.firstChild)).toBe(true);
	expect(back.firstChild!.lastChild!.textContent).toBe(said);
});
