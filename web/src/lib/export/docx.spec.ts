import { describe, expect, it } from 'vitest';
import type { Book } from '../book/types';
import { exportDocx, type DocxOptions } from './docx';
import {
	all,
	BAD_LINKS,
	body,
	bookOf,
	DATE,
	fullBook,
	h,
	HOSTILE,
	image,
	link,
	node,
	p,
	parseXml,
	section,
	t,
	textOf,
	unzip,
	unzipText,
	type Element
} from './testBook';

async function make(book: Book, options: DocxOptions = {}) {
	const result = await exportDocx(book, { date: DATE, ...options });
	const files = await unzipText(result.bytes, /\.(xml|rels)$/);
	const xml = Object.fromEntries(Object.entries(files).map(([n, text]) => [n, parseXml(text)]));
	const document = xml['word/document.xml'];
	return { ...result, xml, document, paragraphs: all(document, 'w:p') };
}
const styleOf = (e: Element) => all(e, 'w:pStyle')[0]?.attrs['w:val'];
const styled = (paragraphs: Element[], style: RegExp) =>
	paragraphs.filter((x) => style.test(styleOf(x) ?? '')).map((x) => [styleOf(x), textOf(x)]);

describe('a Word document', () => {
	it('is whole: every part has a type, and every relationship leads somewhere', async () => {
		const { bytes, xml, document } = await make(fullBook(), { cover: true });
		const names = [...(await unzip(bytes)).keys()];
		const types = xml['[Content_Types].xml'];
		const overrides = all(types, 'Override').map((o) => o.attrs.PartName.slice(1));
		const defaults = all(types, 'Default').map((d) => d.attrs.Extension);
		for (const name of names)
			expect(overrides.includes(name) || defaults.includes(name.split('.').pop()!), name).toBe(
				true
			);
		for (const name of overrides) expect(names).toContain(name);
		const relations = all(xml['word/_rels/document.xml.rels'], 'Relationship');
		for (const { attrs } of relations)
			if (attrs.TargetMode !== 'External') expect(names).toContain(`word/${attrs.Target}`);
		const ids = relations.map((r) => r.attrs.Id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const used of [
			...all(document, 'w:hyperlink').flatMap((l) => l.attrs['r:id'] ?? []),
			...all(document, 'a:blip').map((b) => b.attrs['r:embed']),
			...all(document, 'w:footerReference').map((f) => f.attrs['r:id'])
		])
			expect(ids).toContain(used);
		const styles = all(xml['word/styles.xml'], 'w:style').map((s) => s.attrs['w:styleId']);
		for (const s of all(document, 'w:pStyle')) expect(styles).toContain(s.attrs['w:val']);
		const lists = all(xml['word/numbering.xml'], 'w:num').map((n) => n.attrs['w:numId']);
		for (const n of all(document, 'w:numId')) expect(lists).toContain(n.attrs['w:val']);
	});

	it('has real headings, each on a new page, parts above chapters', async () => {
		const { paragraphs } = await make(fullBook());
		expect(styled(paragraphs, /^(Title|Heading\d)$/)).toEqual([
			['Title', 'The Lamp Keepers'],
			['Heading1', 'Foreword'],
			['Heading1', 'Part One: Low Water'],
			['Heading2', 'Chapter One: The Quay'],
			['Heading3', 'A heading'],
			['Heading4', 'One that skips'],
			['Heading2', 'Chapter Two'],
			['Heading1', 'Part Two: High Water'],
			['Heading2', 'An Interlude'],
			['Heading2', 'Chapter Three: The Return'],
			['Heading1', 'About Wren']
		]);
		for (const x of paragraphs.filter((x) => /^Heading[12]$/.test(styleOf(x) ?? '')))
			expect(all(x, 'w:pageBreakBefore')).toHaveLength(1);
	});

	it('has a table of contents field whose entries lead to the headings', async () => {
		const { document, paragraphs } = await make(fullBook());
		const contents = all(document, 'w:sdt')[0];
		expect(textOf(all(contents, 'w:instrText')[0]).trim()).toBe('TOC \\o "1-2" \\h \\z \\u');
		expect(all(contents, 'w:fldChar').map((f) => f.attrs['w:fldCharType'])).toEqual([
			'begin',
			'separate',
			'end'
		]);
		const entries = all(contents, 'w:hyperlink');
		expect(entries).toHaveLength(8);
		for (const entry of entries) {
			const at = paragraphs.find((x) =>
				all(x, 'w:bookmarkStart').some((b) => b.attrs['w:name'] === entry.attrs['w:anchor'])
			)!;
			expect(textOf(at)).toBe(textOf(entry));
		}
	});

	it('writes lists, quotes, code, tables, links and marks', async () => {
		const { document, paragraphs, xml, notices } = await make(fullBook());
		const listed = paragraphs
			.filter((x) => all(x, 'w:numPr').length)
			.map((x) => [
				textOf(x),
				all(x, 'w:ilvl')[0].attrs['w:val'],
				all(x, 'w:numId')[0].attrs['w:val']
			]);
		expect(listed).toEqual([
			['Oil', '0', '1'],
			['Wicks', '0', '1'],
			['Long', '1', '2'],
			['Short', '1', '2'],
			['Glass', '0', '1'],
			['Third', '0', '3'],
			['Fourth', '0', '3']
		]);
		const third = all(xml['word/numbering.xml'], 'w:num')[2];
		expect(all(third, 'w:startOverride')[0].attrs['w:val']).toBe('3');
		expect(styled(paragraphs, /^(Quote|Code|SceneBreak|Caption)$/)).toEqual([
			['Quote', 'Keep the light.'],
			['Quote', 'Keep it well.'],
			['Code', 'let a = 1;if (a < 2) b();'],
			['SceneBreak', '* * *'],
			['Caption', 'The first lamp'],
			['SceneBreak', '* * *'],
			['SceneBreak', '* * *']
		]);
		expect(all(document, 'w:tr').map((r) => all(r, 'w:tc').map(textOf))).toEqual([
			['Night', 'Ships'],
			['First', 'Two'],
			['Second', 'None']
		]);
		const everyMark = all(document, 'w:r').find((r) => textOf(r) === 'all of it')!;
		expect(all(everyMark, 'w:rPr')[0].children.map((c) => (c as Element).name)).toEqual([
			'w:b',
			'w:bCs',
			'w:i',
			'w:iCs',
			'w:u'
		]);
		const outside = all(xml['word/_rels/document.xml.rels'], 'Relationship').filter(
			(r) => r.attrs.TargetMode
		);
		expect(outside.map((r) => r.attrs.Target)).toEqual([
			'https://example.com/a?b=1&c=2',
			'mailto:keeper@example.com'
		]);
		expect(all(document, 'wp:docPr').map((d) => d.attrs.descr)).toEqual(['A brass lamp', 'A star']);
		// Half as wide as the page's words, and still 4 by 3.
		const { cx, cy } = all(document, 'wp:extent')[0].attrs;
		expect([Number(cx), Math.round((Number(cx) / Number(cy)) * 100)]).toEqual([2971800, 133]);
		expect(notices).toHaveLength(1);
	});

	it('knows the book, its language and its paper', async () => {
		const { xml, document } = await make(fullBook());
		const core = xml['docProps/core.xml'];
		expect(all(core, 'dc:title').map(textOf)).toEqual(['The Lamp Keepers']);
		expect(all(core, 'dc:creator').map(textOf)).toEqual(['Wren Aldous']);
		expect(all(core, 'dcterms:modified').map(textOf)).toEqual(['2027-03-04T05:06:07Z']);
		expect(all(xml['word/styles.xml'], 'w:lang')[0].attrs['w:val']).toBe('en-US');
		expect(all(document, 'w:pgSz')[0].attrs['w:w']).toBe('12240');
		const british = await make(fullBook({ language: 'en-GB' }));
		expect(all(british.document, 'w:pgSz')[0].attrs['w:w']).toBe('11906');
	});

	it('marks right-to-left paragraphs and words', async () => {
		const { document, xml } = await make(
			bookOf(
				[section('chapter', 'البداية', { body: body(p('قال Harbor وسكت.'), p('In English.')) })],
				{
					language: 'ar'
				}
			)
		);
		const [arabic, english] = all(document, 'w:p').filter((x) => /Harbor|English/.test(textOf(x)));
		expect(all(arabic, 'w:bidi')[0].attrs).toEqual({});
		expect(all(arabic, 'w:r').map((r) => [textOf(r), all(r, 'w:rtl').length])).toEqual([
			['قال ', 1],
			['Harbor', 0],
			[' وسكت.', 1]
		]);
		expect(all(english, 'w:bidi')[0].attrs).toEqual({ 'w:val': '0' });
		expect(all(xml['word/styles.xml'], 'w:lang')[0].attrs['w:bidi']).toBe('ar-EG');
	});

	it('fits cells that span into a grid with no gaps', async () => {
		const cell = (text: string, colspan = 1, rowspan = 1) =>
			node('tableCell', { colspan, rowspan }, p(text));
		const row = (...cells: ReturnType<typeof cell>[]) => node('tableRow', null, ...cells);
		const { document } = await make(
			bookOf([
				section('chapter', 'A', {
					body: body(
						node(
							'table',
							null,
							row(cell('a', 1, 2), cell('b', 2)),
							row(cell('c')),
							row(cell('d', 60, 9))
						)
					)
				})
			])
		);
		const grid = all(document, 'w:gridCol').length;
		const widths = all(document, 'w:tr').map((r) =>
			all(r, 'w:tc').reduce(
				(sum, c) => sum + Number(all(c, 'w:gridSpan')[0]?.attrs['w:val'] ?? 1),
				0
			)
		);
		expect(widths).toEqual([grid, grid, grid]);
		expect(all(document, 'w:vMerge').map((v) => v.attrs['w:val'])).toEqual(['restart', undefined]);
	});

	it('keeps a wide cell out of one that reaches down beside it', async () => {
		const cell = (text: string, colspan: number, rowspan: number) =>
			node('tableCell', { colspan, rowspan }, p(text));
		const { document } = await make(
			bookOf([
				section('chapter', 'A', {
					body: body(
						node(
							'table',
							null,
							node('tableRow', null, cell('a', 1, 1), cell('b', 1, 2)),
							node('tableRow', null, cell('c', 2, 1))
						)
					)
				})
			])
		);
		expect(all(document, 'w:gridCol')).toHaveLength(2);
		const [, second] = all(document, 'w:tr');
		expect(all(second, 'w:tc').map((c) => [textOf(c), all(c, 'w:vMerge').length])).toEqual([
			['c', 0],
			['', 1]
		]);
	});

	it('gives an item that starts with a list its number, and a table its page break', async () => {
		const { document } = await make(
			bookOf([
				section('matter', '', {
					role: 'dedication',
					body: body(
						node('table', null, node('tableRow', null, node('tableCell', null, p('x')))),
						node('bulletList', null, node('listItem', null, node('blockquote', null, p('q'))))
					)
				})
			])
		);
		const paragraphs = all(document, 'w:p');
		const breaks = paragraphs.filter((x) => all(x, 'w:pageBreakBefore').length);
		expect(breaks.map(textOf)).toContain('');
		expect(paragraphs.filter((x) => all(x, 'w:numPr').length)).toHaveLength(1);
	});

	it('stays whole and harmless whatever the book holds', async () => {
		const sections = HOSTILE.map((s) =>
			section('chapter', s, {
				body: body(
					p(s, ...BAD_LINKS.map((l) => t('x', link(l)))),
					h(1, s),
					node('codeBlock', null, t(s)),
					p(image('/pic/lamp', { alt: s, caption: s }))
				)
			})
		);
		const every = HOSTILE.join(' ');
		const { xml, paragraphs } = await make(
			fullBook({ sections, title: every, author: every, description: every }),
			{ separator: every }
		);
		expect(
			all(xml['word/_rels/document.xml.rels'], 'Relationship').some((r) => r.attrs.TargetMode)
		).toBe(false);
		expect(paragraphs.map(textOf)).toContain('<script>alert(1)</script>');
	});
});
