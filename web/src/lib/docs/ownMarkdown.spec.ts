import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import { docExtensions } from './extensions';
import { headless } from './headless';
import { readMarkdown } from './markdownBody';
import { editorMarkdown, markdownReader } from './ownMarkdown';
import { MARKERS } from './formatting';
import { writeMarkdown } from './writeMarkdown';
import { Notices, Pace } from '../import/common';
import { readMarkdown as importMarkdown } from '../import/markdownText';
import { typedText } from '../recovered/read';
import * as Y from 'yjs';

describe('Markdown of its own for each editor', () => {
	it('leaves nothing in the parser that all share', () => {
		headless(new Y.Doc()).close();
		readMarkdown('A ==bright== day');
		typedText([], []);
		markdownReader(docExtensions()).parse('- one');
		expect(marked.defaults.extensions ?? null).toBeNull();
	});

	it('gives no two editors the same one', () => {
		const [one, two] = [editorMarkdown(), editorMarkdown()];
		expect(one.options.marked).not.toBe(two.options.marked);
		expect([one.options.marked, two.options.marked]).not.toContain(marked);
	});

	it('leaves a table that asks for far more cells than it has words as words', async () => {
		const wide = (cols: number, rows: number) =>
			`${'a|'.repeat(cols)}\n${'-|'.repeat(cols)}\n${'b\n'.repeat(rows)}`;
		const imported = async (md: string) =>
			(await importMarkdown(md, 'a.md', new Notices(), new Pace())).blocks.map((b) => b.node);
		const huge = `Before.\n\n${wide(3000, 6000)}\nAfter.`;
		const start = performance.now();
		for (const read of [readMarkdown(huge), await imported(huge)]) {
			expect(JSON.stringify(read)).not.toContain('"table"');
			expect(JSON.stringify(read)).toContain('After.');
		}
		expect(performance.now() - start).toBeLessThan(10_000);
		for (const read of [readMarkdown(wide(5, 200)), await imported(wide(5, 200))])
			expect(JSON.stringify(read)).toContain('"table"');
	});
});

describe('a line that begins with code naming a block', () => {
	const NAMES = [
		...['<details>', '<details open>', '> [!NOTE]', '>[!tip]', '- [ ] milk', '* [x] milk'],
		...['- milk', '1. milk', '# milk', '---', '| a | b |', '```', '<!-- preston:columns 2:1 -->'],
		...['<!-- preston:drawing 7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa -->', '<!-- preston:note -->'],
		...Object.values(MARKERS)
	];
	const imported = async (md: string) => {
		const { blocks } = await importMarkdown(md, 'a.md', new Notices(), new Pace());
		return { type: 'doc', content: blocks.map((b) => b.node) };
	};
	it.each(NAMES)('is one line: %s', async (name) => {
		const line = { type: 'text', text: ' makes one.' };
		const words = [{ type: 'text', text: name, marks: [{ type: 'code' }] }, line];
		const content = [
			{ type: 'paragraph', content: words },
			{ type: 'paragraph', content: [line, { type: 'hardBreak' }, ...words] },
			{
				type: 'taskList',
				content: [
					{
						type: 'taskItem',
						attrs: { checked: false },
						content: [
							{ type: 'paragraph', content: words },
							{ type: 'paragraph', content: words }
						]
					}
				]
			}
		];
		const md = writeMarkdown({ type: 'doc', content });
		const shown = (doc: unknown) => JSON.stringify(doc).split(JSON.stringify(name).slice(1, -1));
		for (const doc of [readMarkdown(md), await imported(md)]) {
			expect(doc.content?.map((n) => n.type)).toEqual(['paragraph', 'paragraph', 'taskList']);
			expect(shown(doc)).toHaveLength(5);
		}
	});

	it('still ends where a block begins under it', () => {
		const md = '`<details>` folds\n<details>\n<summary>Tide</summary>\n\nLow\n\n</details>';
		expect(readMarkdown(md).content?.map((n) => n.type)).toEqual(['paragraph', 'fold']);
		expect(readMarkdown('Low\n> [!NOTE]\n> Tide').content?.map((n) => n.type)).toEqual([
			...['paragraph', 'callout']
		]);
	});
});
