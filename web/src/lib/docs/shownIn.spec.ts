import { getSchema } from '@tiptap/core';
import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from './extensions';
import { headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { markdownReader } from './ownMarkdown';
import { shownIn } from './shownIn';

const extensions = docExtensions();
const ID = '0196f2d4-0000-7000-8000-000000000001';
const LINK = `[Harbor](/notes?note=${ID} "Shown here")`;

it.each([
	[LINK, ID],
	[`[Harbor](/notes?note=${ID})`, null],
	[`See ${LINK}`, null],
	[`${LINK} ${LINK.replace('0001', '0002')}`, null],
	['[Harbor](https://example.com "Shown here")', null],
	[`# ${LINK}`, null]
])('%s shows %s, and is the same link in Markdown', (md, id) => {
	const doc = new Y.Doc();
	new MarkdownCopy(doc, getSchema(extensions)).write(markdownReader(extensions).parse(md));
	const h = headless(doc);
	expect(shownIn(h.editor.state.doc.firstChild!)).toBe(id);
	expect(h.editor.getMarkdown().trim()).toBe(md);
	h.close();
});
