import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from './extensions';
import { headless } from './headless';
import { markdownReader } from './ownMarkdown';

const markdown = markdownReader(docExtensions());
const p = (text = ''): JSONContent =>
	text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' };
const rule: JSONContent = { type: 'horizontalRule' };

/** What a note says once it is written as Markdown and read again, as two people see it. */
function again(content: JSONContent[]) {
	const [here, there] = [headless(new Y.Doc()), headless(new Y.Doc())];
	here.editor.commands.setContent({ type: 'doc', content });
	const was = here.editor.state.doc.toString();
	here.editor.commands.setContent(here.editor.getMarkdown(), { contentType: 'markdown' });
	Y.applyUpdate(there.doc, Y.encodeStateAsUpdate(here.doc));
	const now = [here, there].map((h) => h.editor.state.doc.toString());
	here.close();
	there.close();
	return { was, now };
}

describe('a list written as Markdown and read again', () => {
	it.each([
		['bulletList', 'listItem'],
		['orderedList', 'listItem'],
		['taskList', 'taskItem']
	])('is the same, with dividers and other blocks between its words: %s', (list, item) => {
		const of = (...content: JSONContent[]) => ({
			type: list,
			content: [
				{ type: item, content },
				{ type: item, content: [p('Fish')] }
			]
		});
		const inner = {
			type: 'bulletList',
			content: [{ type: 'listItem', content: [p('Rope'), rule] }]
		};
		const tasks = { type: 'taskList', content: [{ type: 'taskItem', content: [p('Rope'), rule] }] };
		const box = { type: 'callout', attrs: { kind: 'tip' }, content: [p('Mind the tide'), rule] };
		for (const content of [
			[p('Harbor'), rule],
			[p('Harbor'), rule, p('Nets')],
			[p('Harbor'), rule, rule, p('Nets')],
			[p('Harbor'), inner, p('Nets')],
			[p('Harbor'), tasks, p('Nets')],
			[p('Harbor'), box, p('Nets')],
			[p(), rule, p('Nets')],
			[p(), box]
		]) {
			// A text ends in a paragraph, or the editor adds one.
			const { was, now } = again([of(...content), p('End')]);
			expect(now).toEqual([was, was]);
		}
	});

	it('has its empty lines as empty lines', () => {
		const inner = {
			type: 'bulletList',
			content: [p(), p('Rope')].map((x) => ({ type: 'listItem', content: [x] }))
		};
		const { was, now } = again([
			{ type: 'bulletList', content: [{ type: 'listItem', content: [p('Harbor'), inner] }] },
			p('End')
		]);
		expect(now).toEqual([was, was]);
	});
});

it('reads a line of dashes under words in a list as a divider, as older notes have it', () => {
	for (const list of ['- Harbor\n  ---', '1. Harbor\n   ---', '- [ ] Harbor\n  ---'])
		expect(markdown.parse(list).content![0].content![0].content).toEqual([
			expect.objectContaining({ content: [{ type: 'text', text: 'Harbor' }] }),
			expect.objectContaining(rule)
		]);
});
