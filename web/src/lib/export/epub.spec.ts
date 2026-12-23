import { describe, expect, it } from 'vitest';
import type { Book } from '../book/types';
import { exportEpub, type EpubOptions } from './epub';
import {
	all,
	body,
	bookOf,
	DATE,
	fullBook,
	h,
	HOSTILE,
	BAD_LINKS,
	image,
	link,
	node,
	p,
	parseXml,
	pictureFile,
	png,
	section,
	t,
	textOf,
	unzip,
	unzipText,
	type Element
} from './testBook';

async function make(book: Book, options: EpubOptions = {}) {
	const result = await exportEpub(book, { date: DATE, ...options });
	const files = await unzipText(result.bytes, /\.(xhtml|opf|ncx|xml|css)$|^mimetype$/);
	const xml: Record<string, Element> = {};
	for (const [name, text] of Object.entries(files))
		if (/\.(xhtml|opf|ncx|xml)$/.test(name)) xml[name] = parseXml(text);
	return { ...result, files, xml, opf: xml['EPUB/package.opf'] };
}
const attributeNames = (e: Element): string[] => [
	...Object.keys(e.attrs),
	...e.children.flatMap((c) => (typeof c === 'string' ? [] : attributeNames(c)))
];
const metas = (opf: Element, property: string) =>
	all(opf, 'meta')
		.filter((m) => m.attrs.property === property)
		.map(textOf);

describe('an EPUB', () => {
	it('is a zip that begins with its type, stored bare', async () => {
		const { bytes, name, mime } = await make(fullBook());
		const start = new TextDecoder('latin1').decode(bytes.subarray(0, 58));
		expect(start.slice(30)).toBe('mimetypeapplication/epub+zip');
		// Stored, with no extra field.
		expect([bytes[8], bytes[28], bytes[29]]).toEqual([0, 0, 0]);
		expect([name, mime]).toEqual(['The Lamp Keepers.epub', 'application/epub+zip']);
	});

	it('lists every file it holds, once, and a page to each chapter in order', async () => {
		const { bytes, opf, xml } = await make(fullBook());
		const listed = all(opf, 'item').map((i) => `EPUB/${i.attrs.href}`);
		const held = [...(await unzip(bytes)).keys()].filter(
			(n) => n.startsWith('EPUB/') && n !== 'EPUB/package.opf'
		);
		expect([...listed].sort()).toEqual([...held].sort());
		const href = new Map(all(opf, 'item').map((i) => [i.attrs.id, i.attrs.href]));
		const titles = all(opf, 'itemref').map((i) =>
			textOf(all(xml[`EPUB/${href.get(i.attrs.idref)}`], 'title')[0])
		);
		expect(titles).toEqual([
			'Cover',
			'Title Page',
			'Copyright',
			'Dedication',
			'Contents',
			'Foreword',
			'Part One: Low Water',
			'Chapter One: The Quay',
			'Chapter Two',
			'Part Two: High Water',
			'An Interlude',
			'Chapter Three: The Return',
			'About Wren'
		]);
	});

	it('says what the book is', async () => {
		const { opf } = await make(fullBook());
		expect(all(opf, 'dc:title').map(textOf)).toEqual(['The Lamp Keepers', 'A Novel of the Coast']);
		expect(all(opf, 'dc:creator').map(textOf)).toEqual(['Wren Aldous']);
		expect(all(opf, 'dc:language').map(textOf)).toEqual(['en-US']);
		expect(all(opf, 'dc:identifier').map(textOf)).toEqual([
			'urn:uuid:3f0c8a52-6b1d-4c3e-9f77-0a1b2c3d4e5f'
		]);
		expect(metas(opf, 'dcterms:modified')).toEqual(['2027-03-04T05:06:07Z']);
		expect(metas(opf, 'belongs-to-collection')).toEqual(['The Coast Books']);
		expect(metas(opf, 'group-position')).toEqual(['2']);
		const cover = all(opf, 'item').filter((i) => i.attrs.properties === 'cover-image');
		expect(cover.map((c) => c.attrs.href)).toEqual(['images/cover.png']);
		const isbn = await make(fullBook(), { identifier: 'ISBN 978-0-306-40615-7' });
		expect(textOf(all(isbn.opf, 'dc:identifier')[0])).toBe('urn:isbn:9780306406157');
	});

	it('has both tables of contents, alike, and landmarks', async () => {
		const { xml } = await make(fullBook());
		const [toc, landmarks] = all(xml['EPUB/nav.xhtml'], 'nav');
		const links = all(toc, 'a').map((a) => [a.attrs.href, textOf(a)]);
		expect(links.map(([, name]) => name)).toEqual([
			'Copyright',
			'Foreword',
			'Part One: Low Water',
			'Chapter One: The Quay',
			'Chapter Two',
			'Part Two: High Water',
			'An Interlude',
			'Chapter Three: The Return',
			'About Wren'
		]);
		// Chapters sit inside their part.
		expect(all(toc, 'ol')).toHaveLength(3);
		const old = xml['EPUB/toc.ncx'];
		expect(
			all(old, 'navPoint').map((n) => [all(n, 'content')[0].attrs.src, textOf(all(n, 'text')[0])])
		).toEqual(links);
		expect(all(old, 'navPoint').map((n) => n.attrs.playOrder)).toEqual(
			links.map((_, i) => String(i + 1))
		);
		expect(all(landmarks, 'a').map((a) => [a.attrs['epub:type'], a.attrs.href])).toEqual([
			['cover', 'text/cover.xhtml'],
			['titlepage', 'text/page-0001.xhtml'],
			['toc', 'nav.xhtml'],
			['bodymatter', 'text/page-0006.xhtml']
		]);
	});

	it('writes every kind of block and mark', async () => {
		const { xml, notices } = await make(fullBook());
		const chapter = all(xml['EPUB/text/page-0007.xhtml'], 'section')[0];
		expect(chapter.attrs).toMatchObject({ 'epub:type': 'chapter', role: 'doc-chapter' });
		expect(textOf(all(chapter, 'h1')[0])).toBe('Chapter One The Quay');
		const count = (name: string) => all(chapter, name).length;
		expect(
			Object.fromEntries(
				'h2 h3 h4 blockquote ul ol li pre table th td aside figure figcaption img mark u s code em strong br'
					.split(' ')
					.map((n) => [n, count(n)])
			)
		).toEqual({
			h2: 1,
			// A heading that skipped a level does not here.
			h3: 1,
			h4: 0,
			blockquote: 1,
			ul: 3,
			ol: 1,
			li: 9,
			pre: 1,
			table: 1,
			th: 2,
			td: 4,
			aside: 1,
			figure: 1,
			figcaption: 1,
			img: 2,
			mark: 1,
			u: 2,
			s: 1,
			code: 2,
			em: 2,
			strong: 5,
			br: 1
		});
		expect(textOf(all(chapter, 'pre')[0])).toBe('let a = 1;\n\tif (a < 2) b();');
		expect(all(chapter, 'ol')[0].attrs.start).toBe('3');
		expect(all(chapter, 'a').map((a) => [a.attrs.href, textOf(a)])).toEqual([
			['https://example.com/a?b=1&c=2', 'the almanac'],
			['mailto:keeper@example.com', 'write']
		]);
		// One break of its own and one between the scenes.
		expect(
			all(chapter, 'div')
				.filter((d) => d.attrs.class === 'break')
				.map(textOf)
		).toEqual(['* * *', '* * *']);
		expect(textOf(chapter)).not.toContain('SECRET');
		expect(notices).toEqual([
			{
				kind: 'changed',
				where: 'Nine o\u2019clock',
				message: 'Columns were put one under another.',
				count: 1
			}
		]);
	});

	it('claims for accessibility only what is so', async () => {
		const claims = async (book: Book) => {
			const { opf, notices } = await make(book);
			const has = metas(opf, 'schema:accessibilityFeature');
			return {
				alt: has.includes('alternativeText'),
				enough: metas(opf, 'schema:accessModeSufficient'),
				modes: metas(opf, 'schema:accessMode'),
				hazard: metas(opf, 'schema:accessibilityHazard'),
				missing: notices.filter((n) => n.kind === 'missing').map((n) => n.count)
			};
		};
		expect(await claims(fullBook())).toEqual({
			alt: true,
			enough: ['textual'],
			modes: ['textual', 'visual'],
			hazard: ['none'],
			missing: []
		});
		const pictures = (...alts: (string | null)[]) =>
			bookOf(
				[section('chapter', 'A', { body: body(...alts.map((alt) => p(image('/a', { alt })))) })],
				{
					image: async () => pictureFile(png(4, 4))
				}
			);
		// No words, and a file's name, are both nothing said.
		expect(await claims(pictures('A gull', null, 'IMG_2041.jpg'))).toEqual({
			alt: false,
			enough: ['textual,visual'],
			modes: ['textual', 'visual'],
			hazard: ['none'],
			missing: [2]
		});
		expect(await claims(bookOf([section('chapter', 'A')]))).toMatchObject({
			alt: false,
			enough: ['textual'],
			modes: ['textual']
		});
		const conforms = (await make(fullBook())).files['EPUB/package.opf'];
		expect(conforms).not.toMatch(/conformsTo|WCAG/i);
	});

	it('stays whole and harmless whatever the book holds', async () => {
		const sections = HOSTILE.map((s) =>
			section('chapter', s, {
				body: body(
					p(s, t(s, link('https://example.com/?q=' + s)), ...BAD_LINKS.map((l) => t('x', link(l)))),
					h(2, s),
					node('codeBlock', { language: s }, t(s)),
					p(image('/pic/lamp', { alt: s, caption: s })),
					node('fold', null, node('foldTitle', null, t(s)), p(s))
				)
			})
		);
		const all10 = HOSTILE.join(' ');
		const { xml } = await make(
			fullBook({
				sections,
				title: all10,
				subtitle: all10,
				author: all10,
				description: all10,
				series: { name: all10, number: all10 }
			}),
			{ separator: all10, identifier: all10 }
		);
		expect(Object.keys(xml).length).toBeGreaterThan(12);
		for (const [name, root] of Object.entries(xml)) {
			expect(all(root, 'script'), name).toEqual([]);
			expect(attributeNames(root).filter((a) => /^on|^srcdoc$/.test(a))).toEqual([]);
			for (const a of all(root, 'a'))
				expect(a.attrs.href).toMatch(/^(https:\/\/example\.com\/|text\/|nav\.xhtml|images\/)/);
			for (const i of all(root, 'img')) expect(i.attrs.src).toMatch(/^\.\.\/images\/[\w-]+\.png$/);
		}
	});

	it('runs right to left for a book that does, and marks what does not', async () => {
		const { xml, opf } = await make(
			bookOf(
				[section('chapter', 'البداية', { body: body(p('كان البحر هادئا.'), p('In English.')) })],
				{
					language: 'ar'
				}
			)
		);
		expect(all(opf, 'spine')[0].attrs['page-progression-direction']).toBe('rtl');
		const page = xml['EPUB/text/page-0003.xhtml'];
		expect(page.attrs).toMatchObject({ dir: 'rtl', lang: 'ar' });
		expect(all(page, 'p').map((x) => x.attrs.dir)).toEqual([undefined, 'ltr']);
	});

	it('leaves out the cover, contents and title page when told to', async () => {
		const { opf } = await make(fullBook(), { cover: false, contents: false, titlePage: false });
		const spine = all(opf, 'itemref').map((i) => i.attrs.idref);
		expect(spine).not.toContain('nav');
		expect(spine).not.toContain('cover');
		expect(all(opf, 'item').some((i) => i.attrs.properties === 'nav')).toBe(true);
	});
});
