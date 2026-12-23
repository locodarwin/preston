import { expect, it } from 'vitest';
import { base64, exportHtml } from './html';
import {
	all,
	BAD_LINKS,
	body,
	DATE,
	fullBook,
	HOSTILE,
	image,
	link,
	p,
	parseXml,
	png,
	section,
	t,
	textOf
} from './testBook';

const read = (bytes: Uint8Array) => {
	const text = new TextDecoder().decode(bytes);
	// Its styles are CSS, which is not XML.
	return { text, root: parseXml(text.replace(/<style>[^]*?<\/style>/, '')) };
};

it('is one page with its pictures inside, that loads nothing', async () => {
	const { bytes, name } = await exportHtml(fullBook(), { date: DATE });
	const { text, root } = read(bytes);
	expect(name).toBe('The Lamp Keepers.html');
	const images = all(root, 'img');
	expect(images).toHaveLength(3);
	const lamp = Buffer.from(images[1].attrs.src.replace('data:image/png;base64,', ''), 'base64');
	expect(new Uint8Array(lamp)).toEqual(png(640, 480));
	expect(text).toContain(`content="default-src 'none'; img-src data:; style-src 'unsafe-inline'`);
	expect(all(root, 'link')).toEqual([]);
	expect(text).not.toMatch(/url\(|@import|<script/);
	// Its contents lead to places in the page.
	const ids = new Set(all(root, 'section').map((s) => `#${s.attrs.id}`));
	const entries = all(all(root, 'nav')[0], 'a');
	expect(entries.map(textOf)).toHaveLength(9);
	for (const a of entries) expect(ids).toContain(a.attrs.href);
	expect(all(root, 'h1').map(textOf)).toEqual(['The Lamp Keepers']);
	expect(all(root, 'details')).toHaveLength(1);
});

it('stays whole and harmless whatever the book holds', async () => {
	const every = HOSTILE.join(' ');
	const sections = HOSTILE.map((s) =>
		section('chapter', s, {
			body: body(
				p(s, ...BAD_LINKS.map((l) => t('x', link(l)))),
				p(image('/pic/lamp', { alt: s, caption: s }))
			)
		})
	);
	const { bytes } = await exportHtml(
		fullBook({ sections, title: every, author: every, description: every }),
		{ date: DATE }
	);
	const { root } = read(bytes);
	expect(all(root, 'script')).toEqual([]);
	for (const i of all(root, 'img')) expect(Object.keys(i.attrs)).not.toContain('onerror');
	for (const a of all(root, 'a')) expect(a.attrs.href).toMatch(/^#page-\d+$/);
});

it('writes base64 as others do', () => {
	for (const n of [0, 1, 2, 3, 100]) {
		const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 91) & 255);
		expect(new TextDecoder().decode(base64(bytes))).toBe(Buffer.from(bytes).toString('base64'));
	}
});
