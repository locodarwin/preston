import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import type { DetailedNotes } from './details';
import { checkNotes, hrefs, lostWords } from './checking';
import { ImportError } from './common';
import { takeEntries } from './dokuwikiData';
import { importDokuWiki, readDokuWikiZip, type DokuWikiOptions } from './dokuwiki';
import { absolute, cleanId, WikiIndex } from './dokuwikiNames';
import { plain } from './nodes';
import { zip } from './zipFixture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]);
const enc = new TextEncoder();

/** Brings a wiki of these pages in, holding what comes out to the editor's schema. */
async function wiki(
	pages: Record<string, string>,
	media: Record<string, Uint8Array> = {},
	options: DokuWikiOptions = {}
): Promise<DetailedNotes> {
	const out = await importDokuWiki(
		{
			pages: Object.entries(pages).map(([path, text]) => ({ path, text })),
			media: Object.entries(media).map(([path, bytes]) => ({ path, read: async () => bytes }))
		},
		options
	);
	checkNotes(out);
	return out;
}

/** One page's blocks, and what was said about it. */
async function page(text: string, media: Record<string, Uint8Array> = {}) {
	const out = await wiki({ 'low_harbor:quay': text }, media);
	const made = out.notes.find((p) => p.path === 'low_harbor:quay')!;
	return { ...made, blocks: made.body.content!, notices: out.notices, out };
}

const T = (text: string, ...marks: (string | object)[]) =>
	marks.length
		? { type: 'text', text, marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)) }
		: { type: 'text', text };
const link = (href: string) => ({ type: 'link', attrs: { href } });
const P = (...content: object[]) =>
	content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
const says = (out: { notices: { message: string; count: number }[] }, about: RegExp) =>
	out.notices.filter((n) => about.test(n.message)).reduce((n, x) => n + x.count, 0);
const find = (n: JSONContent, type: string): JSONContent[] => [
	...(n.type === type ? [n] : []),
	...(n.content ?? []).flatMap((c) => find(c, type))
];

describe("DokuWiki's words", () => {
	it('keep their marks', async () => {
		const { blocks } = await page(
			"**Bold** //slanted// __under__ ''mono'' <del>gone</del> **//both//** plain"
		);
		expect(blocks).toEqual([
			P(
				T('Bold', 'bold'),
				T(' '),
				T('slanted', 'italic'),
				T(' '),
				T('under', 'underline'),
				T(' '),
				T('mono', 'code'),
				T(' '),
				T('gone', 'strike'),
				T(' '),
				T('both', 'italic', 'bold'),
				T(' plain')
			)
		]);
	});

	it('that mix code with other marks keep both, with a font in place of code', async () => {
		const { blocks } = await page("**''tide.log''**");
		expect(blocks[0].content![0].marks).toEqual([
			{ type: 'bold' },
			{ type: 'textStyle', attrs: { font: 'jetbrains-mono', size: null } }
		]);
	});

	it('left alone stay as typed', async () => {
		const { blocks } = await page(
			'<nowiki>**not bold**</nowiki> and %%[[no link]] // --- %% and 2 ** 3 and a//b'
		);
		expect(plain(blocks[0])).toBe('**not bold** and [[no link]] // --- and 2 ** 3 and a//b');
		expect(find(blocks[0], 'text').every((t) => !t.marks)).toBe(true);
	});

	it('join lines into one, break where asked and show dashes', async () => {
		const { blocks } = await page('One\ntwo\\\\ three -- four --- five :-) C:\\\\harbor');
		expect(blocks).toEqual([
			P(T('One two'), { type: 'hardBreak' }, T('three \u2013 four \u2014 five :-) C:\\\\harbor'))
		]);
	});

	it('raised and lowered become the characters for it, or small, with a notice', async () => {
		const out = await page('H<sub>2</sub>O, x<sup>10</sup>, the 3<sup>rd</sup>');
		expect(plain(out.blocks[0])).toBe('H₂O, x¹⁰, the 3rd');
		expect(out.blocks[0].content!.at(-1)!.marks![0].attrs).toEqual({ font: null, size: 'small' });
		expect(says(out, /Raised and lowered/)).toBe(3);
	});

	it('in footnotes go to the end, numbered, with a notice', async () => {
		const out = await page('The bell((Cast in **1702**.)) rang((Twice (or so))).');
		expect(out.blocks.map(plain)).toEqual([
			'The bell[1] rang[2].',
			'',
			'[1] Cast in 1702.',
			'[2] Twice (or so)'
		]);
		expect(out.blocks[1].type).toBe('horizontalRule');
		expect(says(out, /Footnotes/)).toBe(2);
	});

	it('with macros lose them, by name', async () => {
		const out = await page('~~NOTOC~~\nThe quay ~~DISCUSSION:off~~ at dusk');
		expect(out.blocks).toEqual([P(T('The quay at dusk'))]);
		expect(out.notices.map((n) => n.message)).toEqual([
			'DokuWiki settings were left out: DISCUSSION:off (1), NOTOC (1).'
		]);
	});
});

describe("DokuWiki's links", () => {
	it('to pages are found as DokuWiki finds them', () => {
		expect(cleanId('Mara Vell')).toBe('mara_vell');
		expect(cleanId("The Keeper's Log!")).toBe('the_keeper_s_log');
		expect(cleanId('Élan:Größe')).toBe('elan:groesse');
		expect(cleanId('::a::b..:c_')).toBe('a:b:c');
		expect(cleanId('東京/駅')).toBe('東京_駅');
		expect(absolute('ropes', 'low:quay:start')).toBe('low:quay:ropes');
		expect(absolute(':ropes', 'low:quay:start')).toBe('ropes');
		expect(absolute('other:ropes', 'low:quay:start')).toBe('other:ropes');
		expect(absolute('.ropes', 'low:quay:start')).toBe('low:quay:ropes');
		expect(absolute('.:tar:ropes', 'low:quay:start')).toBe('low:quay:tar:ropes');
		expect(absolute('..:ropes', 'low:quay:start')).toBe('low:ropes');
		expect(absolute('..:..:ropes', 'low:quay:start')).toBe('ropes');
		expect(absolute('~ropes', 'low:quay')).toBe('low:quay:ropes');
	});

	it('to a namespace go to its start page', () => {
		const index = new WikiIndex([
			'people:start',
			'boats:boats',
			'boats:merrow',
			'inns',
			'inns:gull'
		]);
		expect(index.link('people:', 'x')).toEqual({ path: 'people:start', exists: true });
		expect(index.link('people', 'x')).toEqual({ path: 'people:start', exists: true });
		expect(index.link('boats:', 'x')).toEqual({ path: 'boats:boats', exists: true });
		expect(index.link('inns:', 'x')).toEqual({ path: 'inns', exists: true });
		expect(index.link('caves:', 'x')).toEqual({ path: 'caves:start', exists: false });
	});

	it('are kept, to pages nobody has written too', async () => {
		const out = await wiki({
			start:
				'[[people:Mara Vell]] [[people:mara_vell#Early Life|her]] [[Low Tide|tide]] [[#Ropes]]',
			'people:mara_vell': '====== Mara Vell ======\n[[tomas]] and [[:start|home]]'
		});
		const [home, , mara] = out.notes;
		expect(home.path).toBe('start');
		expect(home.body.content).toEqual([
			P(
				T('Mara Vell', link('import-note:people:mara_vell')),
				T(' '),
				T('her', link('import-note:people:mara_vell#early_life')),
				T(' '),
				T('tide', link('import-note:low_tide')),
				T(' '),
				T('Ropes', link('import-note:start#ropes'))
			)
		]);
		expect(hrefs(mara.body)).toEqual(['import-note:people:tomas', 'import-note:start']);
		expect(out.planned).toEqual(['low_tide', 'people:tomas']);
	});

	it('to other places are kept where they are safe', async () => {
		const { blocks, notices } = await page(
			[
				'https://example.com/a_(b)?x=1, www.example.com. <mara@example.com>',
				'[[https://example.com/tide|The tide]] [[tomas@example.com|Tomas]] [[wp>Low tide]]',
				'[[doku>wiki:syntax|Syntax]] [[\\\\server\\share|the share]] [[ferry>42|A ferry]]',
				'[[javascript:alert(1)|press]] [[file:///etc/passwd|keys]]'
			].join('\n\n')
		);
		expect(blocks.flatMap(hrefs)).toEqual([
			'https://example.com/a_(b)?x=1',
			'http://www.example.com',
			'mailto:mara@example.com',
			'https://example.com/tide',
			'mailto:tomas@example.com',
			'https://en.wikipedia.org/wiki/Low_tide',
			'https://www.dokuwiki.org/wiki:syntax'
		]);
		expect(plain(blocks[2])).toBe('Syntax the share (\\\\server\\share) A ferry (ferry>42)');
		expect(plain(blocks[3])).toBe('press (javascript:alert(1)) keys (file:///etc/passwd)');
		expect(notices[0].count).toBe(4);
	});
});

describe("DokuWiki's blocks", () => {
	it('are headings by their number of signs, the first the title', async () => {
		const { title, blocks } = await page(
			'====== The Quay ======\n===== Ropes =====\n==== Tar ====\n=== Pitch ===\n== Oakum ==\nEnd'
		);
		expect(title).toBe('The Quay');
		expect(blocks.map((b) => [b.type, b.attrs?.level, plain(b)])).toEqual([
			['heading', 2, 'Ropes'],
			['heading', 3, 'Tar'],
			['heading', 4, 'Pitch'],
			['heading', 5, 'Oakum'],
			['paragraph', undefined, 'End']
		]);
	});

	it('keep the first heading in place when something is above it', async () => {
		const { title, blocks } = await page('Before\n\n===== Ropes =====');
		expect(title).toBe('Ropes');
		expect(blocks.map(plain)).toEqual(['Before', 'Ropes']);
	});

	it('are lists in lists, bulleted and numbered', async () => {
		const { blocks } = await page(
			'  * Boats\n    - Merrow\n    - Gull\n      * Oars\n  * Ropes\n  - One\n\ttail'
		);
		const item = (...content: object[]) => ({ type: 'listItem', content });
		const ol = (...content: object[]) => ({
			type: 'orderedList',
			attrs: { start: 1, type: null },
			content
		});
		const ul = (...content: object[]) => ({ type: 'bulletList', content });
		expect(blocks).toEqual([
			ul(
				item(P(T('Boats')), ol(item(P(T('Merrow'))), item(P(T('Gull')), ul(item(P(T('Oars'))))))),
				item(P(T('Ropes')))
			),
			ol(item(P(T('One')))),
			P(T('tail'))
		]);
	});

	it('are list items with code of many lines in them', async () => {
		const { blocks } = await page('  * Log <code>\nfirst\n  * second\n</code>\n  * Next');
		expect(blocks).toHaveLength(1);
		const [log, next] = blocks[0].content!;
		expect(log.content!.map((b) => [b.type, plain(b)])).toEqual([
			['paragraph', 'Log'],
			['codeBlock', 'first\n  * second']
		]);
		expect(plain(next)).toBe('Next');
	});

	it('are tables with headers, sides and cells that span', async () => {
		const { blocks } = await page(
			[
				'^ Boat ^ Crew ^^',
				'| Merrow  | Mara |  [[tomas|Tomas]]|',
				'| :::  |  both  ||',
				'^ Gull | none | a | b |'
			].join('\n')
		);
		const rows = blocks[0].content!.map((r) =>
			r.content!.map((c) => {
				const a = c.attrs!;
				return `${c.type === 'tableHeader' ? '^' : '|'}${plain(c)} ${a.colspan}x${a.rowspan} ${a.align ?? '-'}`;
			})
		);
		expect(rows).toEqual([
			['^Boat 1x1 -', '^Crew 2x1 -', '| 1x1 -'],
			['|Merrow 1x2 left', '|Mara 1x1 -', '|Tomas 1x1 right', '| 1x1 -'],
			['|both 2x1 center', '| 1x1 -'],
			['^Gull 1x1 -', '|none 1x1 -', '|a 1x1 -', '|b 1x1 -']
		]);
	});

	it('are quotes in quotes, code, typed text and rules', async () => {
		const { blocks } = await page(
			'> One\n> two\n>> Three\n----\n<code python tide.py>\nif low:\n  row()\n</code>\n<file>\nas is\n</file>\n\n  typed **as is**\n    more\nend'
		);
		expect(blocks[0]).toEqual({
			type: 'blockquote',
			content: [
				P(T('One'), { type: 'hardBreak' }, T('two')),
				{ type: 'blockquote', content: [P(T('Three'))] }
			]
		});
		expect(blocks.slice(1).map((b) => [b.type, b.attrs?.language, plain(b)])).toEqual([
			['horizontalRule', undefined, ''],
			['paragraph', undefined, 'tide.py'],
			['codeBlock', 'python', 'if low:\n  row()'],
			['codeBlock', null, 'as is'],
			['codeBlock', null, 'typed **as is**\n  more'],
			['paragraph', undefined, 'end']
		]);
	});

	it('never run or draw the HTML in them', async () => {
		const out = await page(
			'<html><script>alert(1)</script></html>\n\n<b onclick="x()">hi</b> <img src=x>'
		);
		expect(out.blocks[0]).toMatchObject({ type: 'codeBlock', attrs: { language: 'html' } });
		expect(plain(out.blocks[0])).toBe('<script>alert(1)</script>');
		expect(plain(out.blocks[1])).toBe('hi <img src=x>');
		expect(says(out, /not run/)).toBe(1);
	});
});

describe("DokuWiki's media", () => {
	it('come along with size, side and caption', async () => {
		const out = await page(
			'{{ :maps:Low Harbor.png?360 |The harbor}}\n\nSee {{.:pier.png}} and {{:maps:low_harbor.png?linkonly|the map}}',
			{ 'maps:low_harbor.png': PNG, 'low_harbor:pier.png': PNG, 'spare.png': PNG }
		);
		expect(out.blocks[0].content![0].attrs).toMatchObject({
			src: 'import:low_harbor.png',
			size: 50,
			side: 'center',
			alt: 'The harbor',
			caption: 'The harbor'
		});
		expect(out.blocks[1].content![1].attrs).toMatchObject({
			src: 'import:pier.png',
			caption: null
		});
		expect(out.blocks[1].content![3].marks![0].attrs!.href).toBe('import:low_harbor.png');
		expect(out.out.files.map((f) => [f.name, f.mime])).toEqual([
			['low_harbor.png', 'image/png'],
			['pier.png', 'image/png']
		]);
		expect(says(out, /no note uses/)).toBe(1);
	});

	it('keep their names apart, and their words when they cannot come', async () => {
		const svg = enc.encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
		const out = await page(
			'{{:a:map.png}} {{:b:map.png}} {{:gone.png|A lost map}} {{:bad.svg|A chart}} {{https://example.com/x.png|Far off}} {{:notes.pdf}}',
			{ 'a:map.png': PNG, 'b:map.png': PNG, 'bad.svg': svg, 'notes.pdf': enc.encode('%PDF') }
		);
		expect(out.out.files.map((f) => f.name)).toEqual([
			'map.png',
			'map-2.png',
			'bad.svg',
			'notes.pdf'
		]);
		// Only what draws is left of it.
		expect(new TextDecoder().decode(out.out.files[2].bytes)).not.toMatch(/onload|alert/);
		expect(plain(out.blocks[0])).toContain('A lost map (gone.png)  Far off notes.pdf');
		expect(hrefs(out.blocks[0])).toContain('https://example.com/x.png');
		expect(out.notices.map((n) => n.kind)).toEqual(['missing', 'changed']);
	});

	it('can be what a link shows', async () => {
		const { blocks } = await page('[[people:mara|{{:mara.png}}]]', { 'mara.png': PNG });
		expect(blocks[0].content![0]).toMatchObject({
			type: 'image',
			marks: [link('import-note:people:mara')]
		});
	});
});

describe("plugins' tags", () => {
	it('become columns, boxes and folds, and are counted', async () => {
		const out = await page(
			[
				'<grid>',
				'  <col sm="8">',
				'    <panel title="Tides">',
				'High at noon.',
				'    </panel>',
				'  </col>',
				'  <col sm="4"><well>Low at dusk.</well></col>',
				'</grid>',
				'<alert type="danger">Rocks!</alert>',
				'<WRAP center round tip 60%>',
				'  * Bring rope',
				'</WRAP>',
				'<button type="primary" collapse="log">The //log//</button>',
				'<collapse id="log" collapsed="true">Day one.</collapse>',
				'<accordion><panel title="Crew">Mara</panel></accordion>'
			].join('\n')
		);
		expect(out.blocks.map((b) => b.type)).toEqual([
			'columns',
			'callout',
			'callout',
			'fold',
			'fold'
		]);
		const [cols, danger, tip, log, crew] = out.blocks;
		expect(cols.attrs!.layout).toBe('2:1');
		expect(cols.content!.map((c) => c.content!.map(plain))).toEqual([
			['Tides', 'High at noon.'],
			['Low at dusk.']
		]);
		expect(danger.attrs!.kind).toBe('caution');
		expect(tip.attrs!.kind).toBe('tip');
		expect(tip.content![0].type).toBe('bulletList');
		expect(log.content!.map(plain)).toEqual(['The log', 'Day one.']);
		expect(crew.content!.map(plain)).toEqual(['Crew', 'Mara']);
		expect(out.notices).toHaveLength(1);
		expect(out.notices[0]).toMatchObject({ kind: 'changed', count: 11 });
		expect(out.notices[0].message).toContain('col (2), panel (2), accordion (1), alert (1)');
	});

	it('among words keep the words, their links and what they say on hover', async () => {
		const { blocks } = await page(
			[
				'<button url="people:mara">Mara</button><button url="https://example.com">Out</button>',
				'^ <label type="info">New</label> | <text weight="bold">Old</text> <icon star> |',
				'<popover title="Tar" content="Sticky stuff">pitch</popover> <bar value="40"></bar>'
			].join('\n\n')
		);
		expect(blocks[0]).toEqual(
			P(T('Mara', link('import-note:people:mara')), T(' '), T('Out', link('https://example.com')))
		);
		expect(plain(blocks[1])).toBe('NewOld');
		expect(plain(blocks[2])).toBe('Tar pitch (Sticky stuff)');
		expect(plain(blocks[3])).toBe('40%');
	});

	it('of four or more columns fill rows, or stack', async () => {
		const col = (n: number, s: string) => `<col sm="${n}">${s}</col>`;
		const { blocks } = await page(
			`<row>${col(3, 'a')}${col(3, 'b')}${col(3, 'c')}${col(3, 'd')}${col(12, 'wide')}${col(4, 'e')}${col(4, 'f')}${col(4, 'g')}</row>`
		);
		expect(blocks.map((b) => [b.type, plain(b)])).toEqual([
			['columns', 'ab'],
			['columns', 'cd'],
			['paragraph', 'wide'],
			['columns', 'efg']
		]);
	});

	it('left open, closed twice or not known lose nothing', async () => {
		const out = await page(
			'<well>Open\n\n</panel>Closed\n\n<kraken size="9">Deep</kraken> <WRAP>x'
		);
		expect(out.blocks.map(plain).join(' ')).toBe('Open Closed <kraken size="9">Deep</kraken> x');
		expect(out.notices.at(-1)!.message).toBe(
			'Tags that are not known here were kept as text: kraken (1).'
		);
	});
});

describe('a wiki', () => {
	it('has a page for each namespace, with the others under it', async () => {
		const out = await wiki({
			start: '====== Home ======',
			'people:start': '====== The Cast ======',
			'people:mara': 'Mara',
			'people:crew:tomas': 'Tomas',
			'places:low_harbor': '[[places:|All places]]',
			boats: 'Boats',
			'boats:merrow': 'The Merrow'
		});
		expect(out.notes.map((p) => [p.path, p.parent, p.title])).toEqual([
			['start', null, 'Home'],
			['boats', null, 'Boats'],
			['boats:merrow', 'boats', 'Merrow'],
			['places:start', null, 'Places'],
			['places:low_harbor', 'places:start', 'Low harbor'],
			['people:start', null, 'The Cast'],
			['people:crew:start', 'people:start', 'Crew'],
			['people:crew:tomas', 'people:crew:start', 'Tomas'],
			['people:mara', 'people:start', 'Mara']
		]);
		expect(out.planned).toEqual([]);
	});

	it('leaves out the help every DokuWiki has, unless asked or changed', async () => {
		const pages = {
			'wiki:syntax': '====== Formatting Syntax ======\nHow to',
			'wiki:welcome': '====== Our own welcome ======',
			notes: 'Notes'
		};
		const out = await wiki(pages);
		expect(out.notes.map((p) => p.path)).not.toContain('wiki:syntax');
		expect(out.notes.map((p) => p.path)).toContain('wiki:welcome');
		expect(out.notices).toEqual([
			{
				kind: 'left-out',
				where: 'wiki:syntax',
				message: "DokuWiki's own help pages were left out.",
				count: 1
			}
		]);
		expect((await wiki(pages, {}, { helpPages: true })).notes.map((p) => p.path)).toContain(
			'wiki:syntax'
		);
	});

	it('gives a page the fields of its data entries, and their kind', async () => {
		const out = await wiki({
			'people:mara':
				'====== Mara ======\n---- dataentry major_character ----\n# a remark\nage : 41 # when it opens\nhome_page : :places:quay\nboss_page : odile\nmotto : low: tide \\# 9\nempty :\n----\nShe counts.\n<code>\n---- dataentry sample ----\na : b\n----\n</code>',
			'places:quay': 'Wet.\n---- dataentry place ----\nnever : ended'
		});
		const mara = out.notes.find((p) => p.path === 'people:mara')!;
		expect(mara.details).toEqual({
			aliases: [],
			template: 'major character',
			fields: [
				{ name: 'Age', value: '41' },
				{ name: 'Home', value: ':places:quay', link: 'places:quay' },
				{ name: 'Boss', value: 'odile' },
				{ name: 'Motto', value: 'low: tide # 9' }
			]
		});
		expect(plain(mara.body)).not.toContain('41');
		expect(plain(mara.body)).toContain('She counts.');
		expect(plain(mara.body)).toContain('dataentry sample');
		const quay = out.notes.find((p) => p.path === 'places:quay')!;
		expect(quay.details).toBeUndefined();
		expect(plain(quay.body)).toContain('never : ended');
	});

	it('takes a page that only leads to another as its other name', async () => {
		const out = await wiki({
			start: '[[tide_clerk]] [[clerk]] [[a]] [[lost]] [[old:start]]',
			mara: 'She counts. [[clerk|Me]]',
			tide_clerk: '~~REDIRECT>mara~~\n',
			clerk: '#REDIRECT [[tide clerk|x]]',
			a: '~~REDIRECT>b~~',
			b: '~~REDIRECT>a~~',
			lost: '~~REDIRECT>nowhere~~',
			'old:start': '~~REDIRECT>:mara~~',
			'old:boat': 'Hull.'
		});
		expect(out.notes.map((p) => p.path).sort()).toEqual(
			['a', 'b', 'lost', 'mara', 'old:boat', 'old:start', 'start'].sort()
		);
		const mara = out.notes.find((p) => p.path === 'mara')!;
		expect(mara.details).toEqual({
			aliases: ['Tide clerk', 'Clerk'],
			template: '',
			fields: []
		});
		expect(hrefs(out.notes[0].body)).toEqual(
			['mara', 'mara', 'a', 'lost', 'old:start'].map((p) => `import-note:${p}`)
		);
		expect(hrefs(mara.body)).toEqual(['import-note:mara']);
	});

	it('makes templates of what new pages start from', async () => {
		const source = await readDokuWikiZip(
			zip({
				'data/pages/people/mara.txt': 'x',
				'data/pages/people/_template.txt':
					'====== @!!NOTE@ ======\nBy @NAME@\n\n===== Voice =====\n[[@NS@:start|Everybody]] {{no.png}}',
				'data/pages/_template.txt': '====== @PAGE@ ======\n@DATE@'
			})
		);
		const out = await importDokuWiki(source);
		checkNotes(out);
		expect(out.notes.map((p) => p.path)).toEqual(['people:start', 'people:mara']);
		expect(out.notices).toEqual([]);
		// One with nothing but what is filled in says nothing.
		expect(out.templates?.map((t) => t.name)).toEqual(['People']);
		const body = out.templates![0].body;
		expect(plain(body)).toContain('Voice');
		expect(plain(body)).toContain('Everybody');
		expect(plain(body)).not.toContain('@');
		expect(hrefs(body)).toEqual([]);
	});

	it('of many open code tags and entries is read at once', async () => {
		const many = '<code\n---- dataentry x ----\na : b\n'.repeat(40_000);
		const began = performance.now();
		expect(takeEntries(many).entries).toEqual([]);
		expect(performance.now() - began).toBeLessThan(1000);
	});

	it('is read from a zip of its data folder', async () => {
		const files = {
			'dokuwiki/data/pages/start.txt':
				'\ufeff====== Home ======\r\n{{maps:harbor.png}} [[m%C3%B6we]]',
			'dokuwiki/data/pages/v%C3%B6gel/m%C3%B6we.txt': 'Gull',
			'dokuwiki/data/pages/v%C3%B6gel/__template.txt': 'New bird',
			'dokuwiki/data/media/maps/harbor.png': PNG,
			'dokuwiki/data/attic/start.1700000000.txt': 'Old',
			'dokuwiki/conf/users.auth.php': 'secret',
			'__MACOSX/dokuwiki/data/pages/._start.txt': 'junk'
		};
		for (const stored of [false, true]) {
			const source = await readDokuWikiZip(zip(files, { stored }));
			expect(source.pages.map((p) => p.path)).toEqual(['start', 'vögel:möwe']);
			expect(source.media.map((m) => m.path)).toEqual(['maps:harbor.png']);
			const out = await importDokuWiki(source);
			checkNotes(out);
			expect(out.notes.map((p) => p.title)).toEqual(['Home', 'Vögel', 'Möwe']);
			expect(out.files[0].bytes).toEqual(PNG);
			expect(out.templates?.map((t) => [t.name, plain(t.body)])).toEqual([['Vögel', 'New bird']]);
		}
		// A plugin's zip, and one with no folders of DokuWiki's at all.
		expect(
			(await readDokuWikiZip(zip({ 'pages/a/b.txt': 'x', 'media/c.png': PNG }))).pages[0].path
		).toBe('a:b');
		expect((await readDokuWikiZip(zip({ 'a/b.txt': 'x' }))).pages[0].path).toBe('a:b');
		await expect(readDokuWikiZip(zip({ 'a.png': PNG }))).rejects.toThrow(ImportError);
	});

	it('that means harm is refused', async () => {
		await expect(readDokuWikiZip(zip({ 'data/pages/../../x.txt': 'x' }))).rejects.toThrow(
			/outside/
		);
		await expect(readDokuWikiZip(new Uint8Array(100))).rejects.toThrow(ImportError);
		await expect(
			readDokuWikiZip(zip({ 'data/pages/a.txt': new Uint8Array(40 << 20) }))
		).rejects.toThrow(/larger/);
		await expect(wiki({ [`${'a:'.repeat(500)}b`]: 'x' })).rejects.toThrow(/deeper/);
	});

	it('stops when asked, and says how far it is', async () => {
		const stop = new AbortController();
		stop.abort();
		await expect(wiki({ a: 'x' }, {}, { signal: stop.signal })).rejects.toThrow(/abort/i);
		const seen: number[] = [];
		await wiki({ a: 'x' }, {}, { onProgress: (f) => seen.push(f) });
		expect(seen.at(-1)).toBe(1);
	});

	it('made of nothing but opening marks takes no longer than another', async () => {
		const marks = [
			'**',
			'//',
			"''",
			'((',
			'[[',
			'{{',
			'%%',
			'<code>',
			'<well>',
			'<text>',
			'<del>',
			'<a "',
			'~~A',
			'>',
			'||',
			'  * ',
			'^',
			'==',
			'<button collapse="x">'
		];
		for (const m of marks) {
			const from = performance.now();
			await wiki({ a: m.repeat(20_000), b: `${m}x\n`.repeat(5_000), c: `x ${m}y `.repeat(5_000) });
			expect(performance.now() - from, m).toBeLessThan(5000);
		}
	}, 60_000);
});

// Pieces of a page, put together at random: whatever comes out has to be a
// body the editor can hold, and hold every word that went in.
const PIECES = [
	'**',
	'//',
	'__',
	"''",
	'<del>',
	'</del>',
	'<sub>',
	'</sub>',
	'<sup>',
	'</sup>',
	'%%',
	'((',
	'))',
	'[[',
	']]',
	'|',
	'{{',
	'}}',
	'^',
	':::',
	'\n',
	'\n',
	'\n\n',
	'\n  * ',
	'\n    - ',
	'\n| ',
	'\n^ ',
	'\n> ',
	'\n>> ',
	'\n----\n',
	'\n==== ',
	' ====\n',
	'\\\\ ',
	'<nowiki>',
	'</nowiki>',
	'\n<code>\n',
	'\n</code>\n',
	'\n  ',
	' ',
	' ',
	'  ',
	'https://example.com/',
	'<WRAP info>',
	'</WRAP>',
	'<col sm="6">',
	'</col>',
	'<row>',
	'</row>',
	'<well>',
	'</well>',
	'<button>',
	'</button>',
	'<text weight="bold">',
	'</text>',
	'<collapse id="k">',
	'</collapse>',
	'<button collapse="k">',
	'<panel title="tarred">',
	'</panel>',
	'<accordion>',
	'</accordion>',
	'<tab title="knots">',
	'</tab>',
	'<blockquote>',
	'</blockquote>',
	' --- ',
	':',
	'#',
	'[[harbor|',
	'{{map.png|',
	'<columns>',
	'<newcolumn>',
	'</columns>',
	'<listgroup>',
	'</listgroup>',
	'<listgroup-item>',
	'</listgroup-item>',
	'<hidden rope>',
	'</hidden>'
];
const NAMES = ['mara', 'tomas', 'gull', 'tide', 'oar', 'salt', 'bell', 'quay', 'ferry', 'lamp'];

function random(seed: number) {
	let s = seed;
	return (n: number) => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return Math.floor((s / 2 ** 32) * n);
	};
}

/** A page's words, without what its tags say to the plugin alone. */
const said = (src: string) =>
	src.replace(/<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?>/g, (t) => {
		const words = /(?:title="([^"]*)"|<hidden (\w+)>)/.exec(t);
		return words ? ` ${words[1] ?? words[2]} ` : ' ';
	});

describe('no word is lost', () => {
	it('from pages put together at random', async () => {
		const lost: string[] = [];
		for (let seed = 1; seed <= 3000; seed++) {
			const pick = random(seed * 7919);
			let src = '';
			// Each word is one of a kind, so that one lost shows.
			for (let i = 0; i < 4 + pick(30); i++)
				src += pick(3) ? PIECES[pick(PIECES.length)] : ` ${NAMES[pick(NAMES.length)]}${i} `;
			const out = await importDokuWiki({
				pages: [{ path: 'low:quay', text: src }],
				media: [{ path: 'low:map.png', read: async () => PNG }]
			});
			checkNotes(out);
			const missing = lostWords(said(src), [out.notes, out.notices]).filter((w) => /\d/.test(w));
			if (missing.length) lost.push(`${seed}: ${missing} of ${JSON.stringify(src)}`);
		}
		expect(lost.slice(0, 5)).toEqual([]);
	}, 60_000);
});
