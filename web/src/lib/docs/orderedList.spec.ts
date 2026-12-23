import { getSchema, type JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import type { Plugin } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { readMarkdown as readBody } from '../components/exchange/markdownBody';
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
	'xii) the coast',
	'a) or b), she said.',
	'ok. Then we go.'
];
// Every way the app reads Markdown.
const manager = new MarkdownManager({ extensions: docExtensions() });
const readers: Record<string, (md: string) => Promise<JSONContent> | JSONContent> = {
	'the editor, its Markdown view, templates and Markdown files': (md) => manager.parse(md),
	'a section with no live document here, as it is exported': readBody,
	comments: parseComment,
	'an import': async (md) => ({
		type: 'doc',
		content: (
			await readImport(md, 'draft.md', new Notices(), { step: async () => {} } as never)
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
	it.each(OPENINGS)('leaves "%s" as it was pasted', (text) => {
		expect(paste(text)).toBeNull();
	});
	it('leaves lines numbered by letters or in Roman', () => {
		expect(paste('I. She came.\nII. She left.')).toBeNull();
		expect(paste('1. She came.\nI. Compton left.')).toBeNull();
	});
	it('makes a list of numbered lines', () => {
		expect(paste('1. one\n2. two')).toMatchObject({ type: 'orderedList' });
		expect(paste('1. one', '<p>1. one</p>')).toBeNull();
	});
	it('makes a list while typing after a number and nothing else', () => {
		const theirs = OrderedList.parent!.config.addInputRules! as (
			this: unknown
		) => { find: RegExp }[];
		const rules = theirs.call({
			options: { keepMarks: false, keepAttributes: false },
			type: schema.nodes.orderedList
		});
		const typed = (s: string) => rules.some((r) => r.find.test(s));
		expect(typed('1. ')).toBe(true);
		for (const s of ['No. ', 'Mr. ', 'I. ', 'a. ', 'iv. ', 'a) ']) expect(typed(s), s).toBe(false);
	});
});
