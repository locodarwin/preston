import { getSchema } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { docExtensions } from '../docs/extensions';
import { asDocument, byLink, cleanBody, safeAddress, tidy, type Block } from './body';
import { Notices } from './job';
import { BAD_LINKS, body, everything, image, link, node, p, t } from './testBook';

function clean(content: unknown, appLinks = false) {
	const notices = new Notices();
	const blocks = cleanBody(content, { notices, where: 'Here', appLinks });
	return { blocks, notices: notices.list() };
}

describe('a body made safe', () => {
	it('passes everything the editor writes, saying nothing', () => {
		const { blocks, notices } = clean(everything());
		expect(notices).toEqual([]);
		expect(blocks).toEqual(
			everything().content!.map((n) => expect.objectContaining({ type: n.type }))
		);
		// What comes out is a document the editor takes.
		const doc = getSchema(docExtensions()).nodeFromJSON(asDocument(blocks));
		expect(() => doc.check()).not.toThrow();
		const before = getSchema(docExtensions()).nodeFromJSON(everything());
		expect(doc.textContent).toBe(before.textContent);
	});

	it('takes a drawing out by name, and keeps the words of what it does not know', () => {
		const { blocks, notices } = clean(
			body(
				node('drawingEmbed', { id: 'x', name: 'Harbor map', src: '/x' }),
				node('hologram', null, p('Words in it.')),
				p('Before ', { type: 'emoji', content: [t('smile')] }, ' after'),
				node('mystery', null)
			)
		);
		expect(blocks).toEqual([
			{ type: 'paragraph', content: [{ type: 'text', text: 'Words in it.' }] },
			{
				type: 'paragraph',
				content: ['Before ', 'smile', ' after'].map((text) => ({ type: 'text', text }))
			}
		]);
		expect(notices.map((n) => [n.kind, n.where, n.message, n.count])).toEqual([
			['left-out', 'Here', 'The drawing "Harbor map" was left out.', 1],
			['changed', 'Here', 'Something this export does not know was kept as plain text.', 2],
			['left-out', 'Here', 'Something this export does not know was left out.', 1]
		]);
	});

	it.each([
		null,
		'text',
		{ type: 'doc', content: 'x' },
		{ type: 'doc', content: [null, 1, 'x', [], {}] },
		{ type: 'doc', content: [{ type: '__proto__' }, { type: 'constructor' }] },
		body(node('table', null, node('tableRow', null)), node('bulletList', null)),
		body({ type: 'text', text: 5 as never }, { type: 'paragraph', content: {} as never })
	])('takes nonsense without falling over', (nonsense) => {
		expect(() => clean(nonsense)).not.toThrow();
	});

	it('follows nesting only so far, and keeps the words past it', () => {
		let deep = p('The bottom.');
		for (let i = 0; i < 20_000; i++) deep = node('blockquote', null, deep);
		const { blocks, notices } = clean(body(deep));
		let depth = 0;
		let at = blocks[0];
		for (; at.type === 'blockquote'; at = at.content[0]) depth++;
		expect(depth).toBeLessThan(30);
		expect(at).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'The bottom.' }] });
		expect(notices).toHaveLength(1);
	});

	it('holds attributes to what they can be', () => {
		const { blocks } = clean(
			body(
				node('heading', { level: 99 }, t('H')),
				node('orderedList', { start: 'x"', type: '"><' }, node('listItem', null, p('a'))),
				node('codeBlock', { language: '"><script>' }, t('x')),
				node(
					'table',
					null,
					node(
						'tableRow',
						null,
						node('tableCell', { colspan: 1e9, rowspan: 1e9, colwidth: ['1px;x'], align: 'x' })
					)
				),
				p(image('/a', { size: '50%;x', side: 'url(x)' })),
				p(t('x', { type: 'highlight', attrs: { color: 'red;}' } }))
			)
		);
		expect(blocks.map((b) => ('attrs' in b ? b.attrs : null)).slice(0, 3)).toEqual([
			{ level: 1 },
			{ start: 1, type: null },
			{ language: null }
		]);
		const table = blocks[3] as Block & { type: 'table' };
		expect(table.content[0].content[0].attrs).toEqual({
			colspan: 1,
			rowspan: 1,
			colwidth: null,
			align: null
		});
		expect(JSON.stringify(blocks.slice(4))).not.toMatch(/%;x|url|red/);
	});
});

describe('a link', () => {
	it('that is unsafe becomes its words, with a notice', () => {
		for (const href of BAD_LINKS) {
			const { blocks, notices } = clean(body(p(t('words', link(href)))));
			expect(blocks).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'words' }] }]);
			expect(notices).toHaveLength(1);
		}
	});

	it('is spelled so that no format trips over it', () => {
		const { href } = safeAddress(' HTTPS://Example.com/%zz (a)?q=[1]|"\'<x>\n#ü ') as {
			href: string;
		};
		expect(href).toBe('https://example.com/%25zz%20%28a%29?q=%5B1%5D%7C%22%27%3Cx%3E#%C3%BC');
		expect(safeAddress('http://[::1]/a[b]')).toEqual({ href: 'http://[::1]/a%5Bb%5D' });
		expect(safeAddress('tel:+15550100')).toEqual({ href: 'tel:+15550100' });
		expect(safeAddress(`https://a.example/${'x'.repeat(3000)}`)).toBeNull();
	});

	it('to a place in the app is kept only for a file the app reads back', () => {
		const inApp = body(p(t('page', link('/pages?page=1'))));
		expect(clean(inApp).blocks).toEqual([
			{ type: 'paragraph', content: [{ type: 'text', text: 'page' }] }
		]);
		expect(JSON.stringify(clean(inApp, true).blocks)).toContain('/pages?page=1');
	});

	it('goes around all of its words at once', () => {
		const { blocks } = clean(
			body(p(t('a ', link('https://x.example/')), t('b', 'bold', link('https://x.example/')), 'c'))
		);
		const groups = byLink((blocks[0] as Block & { type: 'paragraph' }).content);
		expect(groups.map((g) => [g.href, g.nodes.length])).toEqual([
			['https://x.example/', 2],
			[null, 1]
		]);
	});
});

it('tidies the ends of a scene and the breaks in it', () => {
	const rule = node('horizontalRule', null);
	const { blocks } = clean(
		body(rule, p(), p('a'), p(), rule, p(' '), rule, p('b'), p(), p('c'), p(), rule)
	);
	expect(tidy(blocks).map((b) => (b.type === 'paragraph' ? b.content.length : '-'))).toEqual([
		1,
		'-',
		1,
		0,
		1
	]);
});
