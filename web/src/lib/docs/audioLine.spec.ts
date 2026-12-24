import { getSchema } from '@tiptap/core';
import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { audioIn } from './audioLine';
import { docExtensions } from './extensions';
import { headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { markdownReader } from './ownMarkdown';

const extensions = docExtensions();
const at = (id: string) => `/api/v1/notebooks/w1/attachments/${id}/file`;
const LINK = `[Voice note, 2:14 PM](${at('a1')} "Audio")`;

it.each([
	[LINK, 'Voice note, 2:14 PM'],
	// One whose file is known to be a sound needs no title.
	[`[Tune](${at('tune')})`, 'Tune'],
	[`[Plan](${at('plan')})`, null],
	[`Hear ${LINK}`, null],
	[`${LINK} ${LINK.replace('a1', 'a2')}`, null],
	['[Voice](https://example.com/a.mp3 "Audio")', null],
	[`# ${LINK}`, null]
])('%s is the player of %s, and the same link in Markdown', (md, name) => {
	const doc = new Y.Doc();
	new MarkdownCopy(doc, getSchema(extensions)).write(markdownReader(extensions).parse(md));
	const h = headless(doc);
	const sound = audioIn(h.editor.state.doc.firstChild!, (src) => src.includes('tune'));
	expect(sound?.name ?? null).toBe(name);
	expect(h.editor.getMarkdown().trim()).toBe(md);
	h.close();
});
