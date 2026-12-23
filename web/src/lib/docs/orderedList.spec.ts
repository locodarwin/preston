import { getSchema, type JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import type { Plugin } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { readMarkdown as readBody } from './markdownBody';
import { Notices } from '../import/common';
import { readMarkdown as readImport } from '../import/markdownText';
import { parseComment } from './comments';
import { docExtensions } from './extensions';
import { OrderedList } from './orderedList';

const words = (n: JSONContent): string =>
	(n.text ?? '') + (n.content ?? []).map(words).join(n.type === 'paragraph' ? '' : '\n');
const kinds = (n: JSONContent) => n.content?.map((c) => c.type);

// How a paragraph may begin and look like a list's marker to a reader that
// takes letters for one.
const OPENINGS = [
	'No. She would not.',
	'Mr. Vale waited.',
	'Dr. No laughed.',
	'St. Ives was far.',
	'I. Compton wrote it.',
	'J. was late.',
	'IV. The gate',
	'xii) the porch',
	'a) or b), she said.',
	'ok. Then we go.',
	'A. Vale signed it.',
	'A. A. Milne wrote it.',
	'e.g. the tide',
	'vs. the wind',
	'Prof. Lind spoke.',
	'M. Dupont came.',
	'C. difficile',
	'V. good, she wrote.',
	'II. The bridge',
	'mm. Yes.'
];
/** A number that counts nothing. Markdown has it for a list, but nobody typing means one. */
const YEARS = ['1984. It was a hard year.', '2024. A year of rain', '01234. The old code'];
// Every way the app reads Markdown.
const manager = new MarkdownManager({ extensions: docExtensions() });
const readers: Record<string, (md: string) => Promise<JSONContent> | JSONContent> = {
	'the editor, its Markdown view, templates and Markdown files': (md) => manager.parse(md),
	'a note with no live document here': readBody,
	comments: parseComment,
	'an import': async (md) => ({
		type: 'doc',
		content: (
			await readImport(md, 'list.md', new Notices(), { step: async () => {} } as never)
		).blocks.map((b) => b.node)
	})
};

describe.each(Object.entries(readers))('Markdown read by %s', (_, read) => {
	it.each(OPENINGS)('keeps a paragraph that begins "%s"', async (md) => {
		const doc = await read(md);
		expect(kinds(doc)).toEqual(['paragraph']);
		expect(words(doc)).toBe(md);
	});
	it('ends a numbered list at such a paragraph', async () => {
		const doc = await read('1. one\n2. two\n\nNo. She would not.');
		expect(kinds(doc)).toEqual(['orderedList', 'paragraph']);
		expect(words(doc.content![1])).toBe('No. She would not.');
	});
	it('still reads numbered lists, with what is in them', async () => {
		const doc = await read('3. one\n4. two **bold**\n\n   No. Never.\n5. [ ] three');
		expect(kinds(doc)).toEqual(['orderedList']);
		expect(doc.content![0].attrs?.start).toBe(3);
		expect(doc.content![0].content).toHaveLength(3);
		expect(words(doc).split('\n').filter(Boolean)).toEqual([
			'one',
			'two bold',
			'No. Never.',
			'[ ] three'
		]);
	});
});

it('reads an empty first item as the editor writes one', () => {
	const item = (...content: JSONContent[]) => ({ type: 'listItem', content });
	const p = (text?: string) =>
		text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' };
	const doc = {
		type: 'doc',
		content: [{ type: 'orderedList', content: [item(p()), item(p('b'))] }, p('After')]
	};
	const md = manager.serialize(doc);
	const schema = getSchema(docExtensions());
	expect(schema.nodeFromJSON(manager.parse(md)).toString()).toBe(
		schema.nodeFromJSON(doc).toString()
	);
});

describe('pasted and typed', () => {
	const schema = getSchema(docExtensions());
	/** What a paste of words alone comes to, or null where the editor's own paste has it. */
	function paste(text: string, html = '') {
		let made: JSONContent | null = null;
		const plugins = OrderedList.config.addProseMirrorPlugins!.call({
			...OrderedList,
			options: OrderedList.options,
			parent: OrderedList.parent!.config.addProseMirrorPlugins!.bind(OrderedList.parent as never)
		} as never) as Plugin[];
		const tr = {
			replaceSelectionWith: (n: { toJSON(): JSONContent }) => ((made = n.toJSON()), tr)
		};
		const event = { clipboardData: { getData: (t: string) => (t === 'text/html' ? html : text) } };
		for (const p of plugins)
			p.props.handlePaste?.call(
				p,
				{ state: { schema, tr }, dispatch: () => {} } as never,
				event as never,
				null as never
			);
		return made as JSONContent | null;
	}
	it.each([...OPENINGS, ...YEARS])('leaves "%s" as it was pasted', (text) => {
		expect(paste(text)).toBeNull();
	});
	it('leaves lines numbered by letters or in Roman', () => {
		expect(paste('I. She came.\nII. She left.')).toBeNull();
		expect(paste('1. She came.\nI. Compton left.')).toBeNull();
		expect(paste('1984. The flood.\n1985. The drought.')).toBeNull();
	});
	it('makes a list of numbered lines', () => {
		expect(paste('1. one\n2. two')).toMatchObject({ type: 'orderedList' });
		expect(paste('\n999. one\r\n1000. two')).toMatchObject({ attrs: { start: 999 } });
		expect(paste('1. one', '<p>1. one</p>')).toBeNull();
	});
	it('makes a list while typing after a number and nothing else', () => {
		const context = {
			options: { keepMarks: false, keepAttributes: false },
			type: schema.nodes.orderedList
		};
		const rules = OrderedList.config.addInputRules!.call({
			...context,
			parent: OrderedList.parent!.config.addInputRules!.bind(context as never)
		} as never) as unknown as { find: RegExp }[];
		const typed = (s: string) => rules.some((r) => r.find.test(s));
		for (const s of ['1. ', '42. ']) expect(typed(s), s).toBe(true);
		for (const s of [...OPENINGS, ...YEARS, 'a) b'])
			for (let i = 1; i <= s.length; i++) expect(typed(s.slice(0, i)), s).toBe(false);
	});
});
