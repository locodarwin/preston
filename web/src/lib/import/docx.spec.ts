import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BookSection } from '../book/types';
import { checkBook, hrefs, sectionsOf } from './checking';
import { ImportError } from './common';
import { readDocx } from './docx';
import { splitManuscript, type SplitChoices } from './manuscript';
import { plain } from './nodes';
import { zip } from './zipFixture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]);
const fixture = (name: string) =>
	new Uint8Array(readFileSync(new URL(`./fixtures/${name}.docx`, import.meta.url)));

const NS =
	'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="a" xmlns:wp="wp" xmlns:mc="mc" xmlns:v="v" xmlns:m="m"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const t = (s: string) => `<w:t xml:space="preserve">${s}</w:t>`;
const r = (s: string, rPr = '') => `<w:r>${rPr && `<w:rPr>${rPr}</w:rPr>`}${t(s)}</w:r>`;
const p = (inner: string, pPr = '') =>
	`<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}${inner.startsWith('<') || !inner ? inner : r(inner)}</w:p>`;
const h = (n: number, s: string) => p(s, `<w:pStyle w:val="Heading${n}"/>`);
const centered = (s: string) => p(s, '<w:jc w:val="center"/>');
const field = (instruction: string, shown: string) =>
	`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${shown}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const image = (id: string, about = '') =>
	`<w:r><w:drawing><wp:inline><wp:docPr id="1" name="x" descr="${about}"/><a:graphic><a:blip r:embed="${id}"/></a:graphic></wp:inline></w:drawing></w:r>`;

const STYLES = `<w:styles ${NS}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
${[1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>`).join('')}
<w:style w:type="paragraph" w:styleId="Counted"><w:name w:val="Counted"/><w:basedOn w:val="Heading1"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Titel"><w:name w:val="Title"/></w:style>
<w:style w:type="paragraph" w:styleId="Thought"><w:name w:val="Thought"/><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>
<w:style w:type="character" w:styleId="Emphasis"><w:name w:val="Emphasis"/><w:rPr><w:i/></w:rPr></w:style></w:styles>`;
const NUMBERING = `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

/** A Word file with this in its body. */
function docx(
	body: string,
	files: Record<string, string | Uint8Array> = {},
	rels = ''
): Uint8Array {
	return zip({
		'[Content_Types].xml': '<Types/>',
		'_rels/.rels': `<Relationships><Relationship Id="a" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
		'word/_rels/document.xml.rels': `<Relationships><Relationship Id="s" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="n" Type="${REL}/numbering" Target="/word/numbering.xml"/>${rels}</Relationships>`,
		'word/styles.xml': STYLES,
		'word/numbering.xml': NUMBERING,
		'word/document.xml': `<?xml version="1.0"?><w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`,
		...files
	});
}

async function book(file: Uint8Array, choices: Partial<SplitChoices> = {}) {
	const m = await readDocx(file);
	const out = splitManuscript(m, { ...m.suggested, ...choices });
	checkBook(out);
	return out;
}

/** A book's sections in short: kind, role, title, # for one with a number, and its paragraphs. */
const outline = (list: BookSection[]): unknown[] =>
	list.map((s) => {
		const body = s.body.content!.map(plain).filter(Boolean);
		const name = `${s.kind}${s.role && `/${s.role}`}${s.numbered ? '#' : ''} ${s.title}`.trim();
		return s.children.length ? [name, ...body, outline(s.children)] : [name, ...body];
	});
const blocksOf = async (body: string, files = {}, rels = '') => {
	const out = await book(docx(body, files, rels));
	return { blocks: out.sections[0].body.content!, notices: out.notices, files: out.files };
};
const link = (href: string) => ({ type: 'link', attrs: { href } });

describe('a Word file from a word processor', () => {
	it('with heading styles becomes parts, chapters and scenes', async () => {
		const out = await book(fixture('styled'));
		expect([out.title, out.author]).toEqual(['The Tide Clerk', 'Mara Example']);
		expect(outline(out.sections)).toEqual([
			[
				'part# Low Water',
				[
					[
						'chapter# The Ledger',
						[
							[
								'scene',
								'The ledger was wet and heavy, ruled and struck on the 3rd.[1]',
								'She slowly turned the page.',
								'[1] Bound in calf.'
							],
							['scene', 'The bell rang at four. See the tables.']
						]
					],
					[
						'chapter# A Quiet Berth',
						'RopeTarredLamp',
						'Oar',
						'BoatCrewMerrowInesTomasOdileBram',
						'A sketch: ',
						'All ships pay.'
					]
				]
			],
			[
				'part# The Assize Bell',
				[
					['chapter#', 'Rain came in.'],
					['chapter/epilogue Epilogue', 'Ten years on.']
				]
			],
			['matter/acknowledgments Acknowledgments', 'To the harbor.']
		]);
		expect(out.files.map((f) => f.mime)).toEqual(['image/png']);
		const berth = sectionsOf(out.sections).find((s) => s.title === 'A Quiet Berth')!;
		expect(berth.body.content!.map((b) => b.type)).toEqual([
			'orderedList',
			'bulletList',
			'table',
			'paragraph',
			'blockquote'
		]);
		expect(
			berth.body.content![2].content!.map((x) => x.content!.map((c) => c.attrs!.rowspan))
		).toEqual([
			[1, 1],
			[2, 1, 1],
			[1, 1]
		]);
		expect(berth.body.content![3].content![1].attrs).toMatchObject({ alt: 'The pier', size: 50 });
		expect(out.notices.map((n) => [n.message.split(' ')[0], n.count])).toEqual([
			['Comments', 1],
			['Tracked', 2],
			['Centered', 1],
			['Raised', 1],
			['Footnotes', 1]
		]);
	});

	it('typed without any styles becomes chapters by its lines', async () => {
		const out = await book(fixture('typed'));
		expect(out.title).toBe('THE LONG SHOAL');
		expect(outline(out.sections)).toEqual([
			['matter/title-page Title page', 'THE LONG SHOAL', 'Bram Example'],
			['matter/dedication Dedication', 'For Odile'],
			['chapter/prologue Prologue', 'It began with fog.'],
			[
				'chapter# The Lamp',
				[
					['scene', 'She lit it.'],
					['scene', 'It went out.']
				]
			],
			['chapter#', 'Chapter two of her life, she thought.', 'Then nothing.', 'THE END']
		]);
	});
});

describe("a Word file's words", () => {
	it('keep their looks, through styles too', async () => {
		const { blocks } = await blocksOf(
			p(
				r('a', '<w:b/>') +
					r('b', '<w:b w:val="0"/>') +
					r('c', '<w:rStyle w:val="Emphasis"/>') +
					r('d', '<w:u w:val="none"/>') +
					r('e', '<w:u w:val="single"/><w:highlight w:val="cyan"/>') +
					r('2', '<w:vertAlign w:val="superscript"/>')
			) +
				p(
					r('thinking ') + r('upright', '<w:rStyle w:val="Emphasis"/>'),
					'<w:pStyle w:val="Thought"/>'
				)
		);
		expect(blocks[0].content).toEqual([
			{ type: 'text', text: 'a', marks: [{ type: 'bold' }] },
			{ type: 'text', text: 'b' },
			{ type: 'text', text: 'c', marks: [{ type: 'italic' }] },
			{ type: 'text', text: 'd' },
			{
				type: 'text',
				text: 'e',
				marks: [{ type: 'underline' }, { type: 'highlight', attrs: { color: 'blue' } }]
			},
			{ type: 'text', text: '²' }
		]);
		expect(blocks[1].content).toEqual([
			{ type: 'text', text: 'thinking ', marks: [{ type: 'italic' }] },
			{ type: 'text', text: 'upright' }
		]);
	});

	it('are as tracked changes left them, with a notice', async () => {
		const { blocks, notices } = await blocksOf(
			p(
				`${r('Keep ')}<w:ins>${r('new ')}</w:ins><w:del><w:r><w:delText>old </w:delText></w:r></w:del>${r('end')}`
			) +
				p('Joined ', '<w:rPr><w:del/></w:rPr>') +
				p('to this.') +
				p(`<w:moveFrom>${r('Moved')}</w:moveFrom>`, '<w:rPr><w:del/></w:rPr>') +
				p(`<w:moveTo>${r('Moved')}</w:moveTo>`)
		);
		expect(blocks.map(plain)).toEqual(['Keep new end', 'Joined to this.', 'Moved']);
		expect(notices).toEqual([
			{ kind: 'changed', where: '', message: 'Tracked changes were taken as accepted.', count: 6 }
		]);
	});

	it('keep the links that are safe, in fields too', async () => {
		const ext = (id: string, to: string) =>
			`<Relationship Id="${id}" Type="${REL}/hyperlink" Target="${to}" TargetMode="External"/>`;
		const { blocks, notices } = await blocksOf(
			p(
				`<w:hyperlink r:id="h1">${r('one')}</w:hyperlink> <w:hyperlink r:id="h2">${r('two')}</w:hyperlink>` +
					`<w:hyperlink r:id="h3">${r('three')}</w:hyperlink><w:hyperlink w:anchor="x">${r('four')}</w:hyperlink>` +
					field(' HYPERLINK "https://example.com/five" ', r('five')) +
					field(' HYPERLINK "javascript:x" ', r('six')) +
					field(' PAGE ', r('7'))
			),
			{},
			ext('h1', 'https://example.com/?a=1&amp;b=2') +
				ext('h2', 'javascript:alert(1)') +
				ext('h3', 'file:///C:/x')
		);
		expect(plain(blocks[0])).toBe('onetwothreefourfivesix7');
		expect(hrefs(blocks[0])).toEqual(['https://example.com/?a=1&b=2', 'https://example.com/five']);
		expect(blocks[0].content![0].marks).toEqual([link('https://example.com/?a=1&b=2')]);
		expect(notices.map((n) => n.message)).toEqual([
			'Links that are not safe are now text.',
			'Links to files on a computer are now text.'
		]);
	});

	it('begin with a drop cap as one word', async () => {
		const cap = '<w:framePr w:dropCap="drop" w:lines="3" w:wrap="around"/>';
		const { blocks } = await blocksOf(
			p('T', cap) + p(r('he tide ') + r('turned.', '<w:i/>')) + p('X')
		);
		expect(blocks.map(plain)).toEqual(['The tide turned.', 'X']);
	});

	it('in text boxes are there once, and hidden ones and the contents are left out', async () => {
		const box = (s: string) => `<w:txbxContent>${p(s)}</w:txbxContent>`;
		const { blocks, notices } = await blocksOf(
			p('Contents line', '<w:pStyle w:val="TOC1"/>') +
				p(
					`${r('Text')}<w:r><mc:AlternateContent><mc:Choice><w:drawing>${box('Boxed')}</w:drawing></mc:Choice><mc:Fallback><w:pict>${box('Boxed')}</w:pict></mc:Fallback></mc:AlternateContent></w:r>${r('Secret', '<w:vanish/>')}`
				) +
				p(
					`${r('x')}<w:r><w:sym w:font="Wingdings" w:char="F09F"/></w:r><m:oMath><m:r><m:t>E=mc</m:t></m:r></m:oMath>`
				)
		);
		expect(blocks.map(plain)).toEqual(['Text', 'Boxed', 'x◆E=mc']);
		expect(notices.map((n) => n.message.split(' ').slice(0, 3).join(' '))).toEqual([
			'The table of',
			'Hidden text was',
			'Text boxes were',
			'Equations became plain',
			'Symbols from a'
		]);
	});

	it('keep pictures from the file, and link to those from elsewhere', async () => {
		const rel = (id: string, to: string, mode = '') =>
			`<Relationship Id="${id}" Type="${REL}/image" Target="${to}" ${mode}/>`;
		const { blocks, files, notices } = await blocksOf(
			p(image('i1', 'The pier')) +
				p(image('i2', 'Far off')) +
				p(image('i3', 'Old chart')) +
				p(image('i4', 'Lost')),
			{ 'word/media/image1.png': PNG, 'word/media/image2.wmf': 'WMF' },
			rel('i1', 'media/image1.png') +
				rel('i2', 'https://example.com/x.png', 'TargetMode="External"') +
				rel('i3', 'media/image2.wmf') +
				rel('i4', '../../outside.png')
		);
		expect(blocks[0].content![0].attrs).toMatchObject({
			src: 'import:image1.png',
			alt: 'The pier'
		});
		expect(blocks.slice(1).map(plain)).toEqual(['Far off', '(Old chart)', '(Lost)']);
		expect(hrefs(blocks[1])).toEqual(['https://example.com/x.png']);
		expect(files.map((f) => f.name)).toEqual(['image1.png']);
		expect(notices.map((n) => n.kind)).toEqual(['changed', 'left-out', 'missing']);
	});

	it('in lists go on counting after a break in the list', async () => {
		const item = (id: number, s: string) =>
			p(s, `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>`);
		const { blocks } = await blocksOf(
			item(1, 'a') + item(1, 'b') + p('between') + item(1, 'c') + item(3, 'd') + item(2, 'e')
		);
		expect(blocks.map((b) => [b.type, b.attrs?.start, plain(b)])).toEqual([
			['orderedList', 1, 'ab'],
			['paragraph', undefined, 'between'],
			['orderedList', 3, 'c'],
			['orderedList', 1, 'd'],
			['bulletList', undefined, 'e']
		]);
	});
});

describe('cutting a manuscript', () => {
	const chapters = (...names: string[]) => names.map((n) => h(1, n) + p(`In ${n}.`)).join('');
	const titles = async (body: string, choices: Partial<SplitChoices> = {}) =>
		outline((await book(docx(body), choices)).sections);

	it('never gives a number the writer did not', async () => {
		expect(await titles(chapters('Low Water', 'High Water'))).toEqual([
			['chapter Low Water', 'In Low Water.'],
			['chapter High Water', 'In High Water.']
		]);
		expect(await titles(chapters('Chapter One: Fog', 'II', '3. Salt', 'Chapter 7: Rope'))).toEqual([
			['chapter# Fog', 'In Chapter One: Fog.'],
			['chapter#', 'In II.'],
			['chapter# Salt', 'In 3. Salt.'],
			['chapter Chapter 7: Rope', 'In Chapter 7: Rope.']
		]);
		expect(await titles(p('Fog', '<w:pStyle w:val="Counted"/>') + p('x'))).toEqual([
			['chapter# Fog', 'x']
		]);
	});

	it('begins chapters at headings that have only the number Word gives them', async () => {
		const counted = p('', '<w:pStyle w:val="Counted"/>');
		const out = await book(
			docx(`${counted}${p('It rained.')}${counted}${p('It stopped.')}${h(1, '')}${p('Then snow.')}`)
		);
		expect(outline(out.sections)).toEqual([
			['chapter#', 'It rained.'],
			['chapter#', 'It stopped.', 'Then snow.']
		]);
	});

	it('takes the line under a bare number as the title, broken lines too', async () => {
		expect(
			await titles(
				h(1, 'Chapter 1') +
					centered('The Lamp') +
					p('x') +
					p(`${r('Chapter 2')}<w:r><w:br/></w:r>${r('The Oar')}`, '<w:pStyle w:val="Heading1"/>') +
					p('y') +
					h(1, 'Chapter 3') +
					p('She ran.')
			)
		).toEqual([
			['chapter# The Lamp', 'x'],
			['chapter# The Oar', 'y'],
			['chapter#', 'She ran.']
		]);
	});

	it('finds parts above chapters, and a title above both', async () => {
		const body = (tops: string[]) =>
			tops.map((s) => h(1, s) + h(2, `${s} a`) + p('x') + h(2, `${s} b`) + p('y')).join('');
		expect((await titles(body(['Ebb', 'Flow']))).map((s) => (s as string[])[0])).toEqual([
			'part Ebb',
			'part Flow'
		]);
		expect((await titles(body(['Tides']))).map((s) => (s as string[])[0])).toEqual([
			'chapter Tides a',
			'chapter Tides b'
		]);
	});

	it('keeps a page beside the parts out of them', async () => {
		const out = await titles(
			h(1, 'Before') +
				p('x') +
				h(1, 'Part One: Ebb') +
				h(2, 'Fog') +
				p('y') +
				h(1, 'About Wren') +
				p('z')
		);
		expect(out).toEqual([
			['chapter Before', 'x'],
			['part# Ebb', [['chapter Fog', 'y']]],
			['chapter About Wren', 'z']
		]);
	});

	it('takes lines alone for headings, not sentences that begin like them', async () => {
		expect(
			await titles(
				p('PART ONE') +
					p('Chapter One') +
					p('Chapter one of the ledger was missing.') +
					p('Part 3 of it too.') +
					p('Chapter Two: Oars') +
					p('x') +
					p('Epilogue') +
					p('y')
			)
		).toEqual([
			[
				'part#',
				[
					['chapter#', 'Chapter one of the ledger was missing.', 'Part 3 of it too.'],
					['chapter# Oars', 'x'],
					['chapter/epilogue Epilogue', 'y']
				]
			]
		]);
		expect(await titles(centered('1') + p('x') + p('I have 2.') + centered('2') + p('y'))).toEqual([
			['chapter#', 'x', 'I have 2.'],
			['chapter#', 'y']
		]);
	});

	it('begins scenes at breaks, or at empty lines when there are no breaks', async () => {
		const few = Array.from({ length: 12 }, (_, i) => p(`l${i}`));
		few.splice(6, 0, p(''));
		const [scenes] = (await titles(h(1, 'Fog') + few.join(''))) as [string, string[][]][];
		expect(scenes[1].map((s) => s.length)).toEqual([7, 7]);
		// Between most paragraphs they are only how it was typed.
		expect((await titles(h(1, 'Fog') + p('a') + p('') + p('b') + p('') + p('c')))[0]).toEqual([
			'chapter Fog',
			'a',
			'b',
			'c'
		]);
		const marked =
			h(1, 'Fog') +
			centered('***') +
			p('a') +
			p('') +
			p('b') +
			centered('⁂') +
			p('c') +
			centered('# # #');
		expect(await titles(marked)).toEqual([
			[
				'chapter Fog',
				[
					['scene', 'a', 'b'],
					['scene', 'c']
				]
			]
		]);
		expect(await titles(marked, { breaks: false })).toEqual([
			['chapter Fog', '***', 'a', 'b', '⁂', 'c', '# # #']
		]);
	});

	it('can be done again another way without reading the file again', async () => {
		const m = await readDocx(
			docx(
				h(1, 'Ebb') +
					p('x') +
					h(2, 'Rope') +
					p('y') +
					p('<w:r><w:br w:type="page"/></w:r>') +
					p('z')
			)
		);
		const cut = (choices: Partial<SplitChoices>) =>
			outline(splitManuscript(m, { ...m.suggested, ...choices }).sections);
		const first = cut({});
		expect(first).toEqual([['chapter Ebb', 'x', 'Rope', 'y', 'z']]);
		expect(cut({ scene: 2 })).toEqual([
			[
				'chapter Ebb',
				[
					['scene', 'x'],
					['scene Rope', 'y', 'z']
				]
			]
		]);
		expect(cut({ part: 1, chapter: 2 })).toEqual([['part Ebb', 'x', [['chapter Rope', 'y', 'z']]]]);
		expect(cut({ chapter: null })).toEqual([['chapter', 'Ebb', 'x', 'Rope', 'y', 'z']]);
		expect(cut({ pages: true, chapter: null }).length).toBe(2);
		expect(cut({})).toEqual(first);
		expect(structuredClone(m)).toEqual(m);
	});

	it('names the pages before the first chapter', async () => {
		const page = '<w:pageBreakBefore/>';
		const out = await titles(
			p('Tides', '<w:pStyle w:val="Titel"/>') +
				p('A novel') +
				p('© 2026 Mara Example', page) +
				p('For Odile', page) +
				p('The sea keeps no ledger.', page) +
				p('\u2014 a harbor saying') +
				chapters('Fog')
		);
		expect(out.map((s) => (s as string[])[0])).toEqual([
			'matter/title-page Title page',
			'matter/copyright Copyright',
			'matter/dedication Dedication',
			'matter/epigraph Epigraph',
			'chapter Fog'
		]);
	});
});

describe('a Word file that means harm', () => {
	it('is refused, with words for people', async () => {
		const doc = (xml: string) => docx('', { 'word/document.xml': xml });
		const bomb = `<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><w:document ${NS}><w:body>${p('&b;')}</w:body></w:document>`;
		await expect(readDocx(doc(bomb))).rejects.toThrow(/its own XML/);
		await expect(readDocx(docx('<w:sdt><w:sdtContent>'.repeat(5000)))).rejects.toThrow(/deeper/);
		await expect(readDocx(docx(`<w:p><w:r><w:t>x`))).rejects.toThrow(ImportError);
		await expect(readDocx(docx(''))).rejects.toThrow(/no text/);
		await expect(readDocx(docx(p('x'), { '../evil.txt': 'x' }))).rejects.toThrow(/outside/);
		await expect(
			readDocx(docx(p('x'), { 'word/styles.xml': ' '.repeat(60 << 20) }))
		).rejects.toThrow(/larger/);
		await expect(readDocx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1]))).rejects.toThrow(
			/save it as \.docx/
		);
		await expect(readDocx(new TextEncoder().encode('hello'))).rejects.toThrow(ImportError);
		await expect(readDocx(zip({ 'a.txt': 'x' }))).rejects.toThrow(/Word document/);
	});
});

describe('a long Word file', () => {
	const words =
		'the harbor kept its own hours and nobody on the quay had ever asked it why not'.split(' ');
	const long = () => {
		const body: string[] = [];
		for (let i = 0, n = 0; n < 200_000; i++) {
			if (i % 250 === 0) body.push(h(1, `Chapter ${i / 250 + 1}`));
			const runs = Array.from({ length: 4 }, (_, k) =>
				r(`${words.join(' ')} `, k % 2 ? '<w:i/><w:sz w:val="24"/>' : '<w:sz w:val="24"/>')
			);
			body.push(i % 60 === 59 ? centered('***') : p(runs.join('')));
			n += 4 * words.length;
		}
		return docx(body.join(''));
	};

	it('is read in a few seconds, cut again at once, and can be stopped', async () => {
		const file = long();
		const seen: number[] = [];
		const from = performance.now();
		const m = await readDocx(file, { onProgress: (f) => seen.push(f) });
		const read = performance.now() - from;
		const again = performance.now();
		const out = splitManuscript(m);
		const cut = performance.now() - again;
		expect(sectionsOf(out.sections).filter((s) => s.kind === 'chapter').length).toBeGreaterThan(10);
		expect(read).toBeLessThan(5000);
		expect(cut).toBeLessThan(500);
		expect(seen.at(-1)).toBe(1);
		expect([...seen].sort((a, b) => a - b)).toEqual(seen);
		const stop = new AbortController();
		const reading = readDocx(file, { signal: stop.signal });
		stop.abort();
		await expect(reading).rejects.toThrow(/abort/i);
	}, 30_000);
});

describe('no word is lost', () => {
	it('from files put together at random, however they are cut', async () => {
		let seed = 12345;
		const pick = (n: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return Math.floor((seed / 2 ** 32) * n);
		};
		let n = 0;
		const w = () => `w${n++}x`;
		const run = (): string =>
			[
				() => r(w()),
				() => r(` ${w()} `, '<w:b/>'),
				() => r(w(), '<w:vertAlign w:val="superscript"/>'),
				() => `<w:ins>${r(w())}</w:ins>`,
				() => field('HYPERLINK "https://example.com"', r(w())),
				() => '<w:r><w:br w:type="page"/></w:r>',
				() => '<w:r><w:br/></w:r>',
				() => `<w:r><w:footnoteReference w:id="${pick(3) + 1}"/></w:r>`,
				() => `<w:r><w:pict><w:txbxContent>${p(w())}</w:txbxContent></w:pict></w:r>`,
				() => `<w:sdt><w:sdtContent>${r(w())}</w:sdtContent></w:sdt>`
			][pick(10)]();
		const props = [
			'',
			'',
			'',
			'<w:jc w:val="center"/>',
			'<w:pStyle w:val="Heading1"/>',
			'<w:pStyle w:val="Heading2"/>',
			'<w:pStyle w:val="Titel"/>',
			'<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>',
			'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>',
			'<w:rPr><w:del/></w:rPr>',
			'<w:ind w:left="720" w:right="720"/>',
			'<w:pageBreakBefore/>',
			'<w:pStyle w:val="Counted"/>'
		];
		const para = () => p(Array.from({ length: pick(4) }, run).join(''), props[pick(props.length)]);
		const element = (): string => {
			const k = pick(12);
			if (k === 0)
				return centered(['***', '#', `Chapter ${pick(5)}`, 'Prologue', 'Part Two', '3'][pick(6)]);
			if (k === 1)
				return `<w:tbl>${Array.from({ length: 1 + pick(3) }, () => `<w:tr>${Array.from({ length: pick(4) }, () => `<w:tc><w:tcPr><w:gridSpan w:val="${1 + pick(3)}"/>${['', '<w:vMerge/>', '<w:vMerge w:val="restart"/>'][pick(3)]}</w:tcPr>${para()}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
			return para();
		};
		const notes = `<w:footnotes ${NS}>${[1, 2, 3].map((i) => `<w:footnote w:id="${i}">${p(`note${i}y`)}</w:footnote>`).join('')}</w:footnotes>`;
		const lost: string[] = [];
		for (let i = 0; i < 400; i++) {
			const body = Array.from({ length: 1 + pick(14) }, element).join('') + p(w());
			const m = await readDocx(
				docx(
					body,
					{ 'word/footnotes.xml': notes },
					`<Relationship Id="f" Type="${REL}/footnotes" Target="footnotes.xml"/>`
				)
			);
			const level = () => [null, 1, 2][pick(3)];
			for (const choices of [
				m.suggested,
				{
					part: level(),
					chapter: level(),
					scene: level(),
					lines: !pick(2),
					breaks: !pick(2),
					blankLines: !pick(2),
					pages: !pick(2),
					folders: null,
					files: null,
					asWritten: false
				}
			]) {
				const out = splitManuscript(m, choices);
				checkBook(out);
				// Each word is one of a kind, so that one lost shows.
				const made = JSON.stringify([out.title, out.sections]);
				const missing = body.match(/w\d+x/g)!.filter((x) => !made.includes(x));
				if (missing.length)
					lost.push(
						`${i}: ${missing} ${JSON.stringify(choices)}${process.env.SHOW ? body.slice(Math.max(0, body.indexOf(missing[0]) - 700), body.indexOf(missing[0]) + 300) : ''}`
					);
			}
		}
		expect(lost.slice(0, 5)).toEqual([]);
	}, 60_000);
});
