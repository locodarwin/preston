import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import { Notices, Pace } from '../import/common';
import { readMarkdown } from '../import/markdownText';
import { parseComment } from './comments';
import { parseMarkdown } from './vectors';

/** What stands in a document, a line for each block. */
const said = (n: JSONContent): string[] =>
	n.type === 'paragraph' || n.type === 'codeBlock'
		? [(n.content ?? []).map((t) => t.text).join('')]
		: (n.content ?? []).flatMap(said);

// shared/doc-vectors.json holds the notes' reader to the server's.
describe('tabs in lists', () => {
	const items = (mark: string) =>
		`${mark} a\tb\n\n  \`\`\`\n  x:\n  \ty\tz\n  \`\`\`\n${mark} c\td`;
	const kept = ['a\tb', 'x:\n\ty\tz', 'c\td'];

	it.each(['-', '- [ ]'])('are kept in notes, comments and imported files (%s)', async (mark) => {
		const md = items(mark);
		expect(said(parseMarkdown(md))).toEqual(kept);
		expect(said(parseComment(md))).toEqual(kept);
		const { blocks } = await readMarkdown(md, '', new Notices(), new Pace());
		expect(blocks.flatMap((b) => said(b.node))).toEqual(kept);
	});

	it('are spaces, as before, in text with the character that stands in for them', () => {
		expect(said(parseMarkdown('- \uffffa\tb'))).toEqual(['\uffffa    b']);
	});
});
