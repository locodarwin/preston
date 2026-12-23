import { describe, expect, it } from 'vitest';
import type { BookSection } from '../book/types';
import { exportMarkdown } from '../export/markdown';
import { fullBook } from '../export/testBook';
import { given, openZip, type SourceFile } from './archive';
import { checkBook, checkPages, hrefs, lostWords, sectionsOf } from './checking';
import { ImportError } from './common';
import { decodeText, detectEncoding } from './encoding';
import { readFrontMatter } from './frontMatter';
import { splitManuscript, type SplitChoices } from './manuscript';
import { importMarkdownPages, readManuscript } from './markdown';
import { plain } from './nodes';
import { zip } from './zipFixture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]);
const enc = new TextEncoder();
const files = (all: Record<string, string | Uint8Array>): SourceFile[] =>
	given(
		Object.entries(all).map(([path, b]) => ({
			path,
			bytes: typeof b === 'string' ? enc.encode(b) : b
		}))
	);

async function book(
	all: string | Record<string, string | Uint8Array>,
	choices: Partial<SplitChoices> = {}
) {
	const m = await readManuscript(files(typeof all === 'string' ? { 'book.md': all } : all));
	const out = splitManuscript(m, { ...m.suggested, ...choices });
	checkBook(out);
	return out;
}
async function pages(all: Record<string, string | Uint8Array>) {
	const out = await importMarkdownPages(files(all));
	checkPages(out);
	return out;
}
const outline = (list: BookSection[]): unknown[] =>
	list.map((s) => {
		const body = s.body.content!.map(plain).filter(Boolean);
		const name = `${s.kind}${s.role && `/${s.role}`}${s.numbered ? '#' : ''} ${s.title}`.trim();
		return s.children.length ? [name, ...body, outline(s.children)] : [name, ...body];
	});

describe('text of unknown encoding', () => {
	const words = '“Odile’s café” \u2014 3 €';
	it('is read whichever way it was written', () => {
		const utf16 = (little: boolean, mark: boolean) => {
			const s = (mark ? '\ufeff' : '') + words;
			const b = new Uint8Array(s.length * 2);
			[...s].forEach((c, i) => new DataView(b.buffer).setUint16(i * 2, c.charCodeAt(0), little));
			return b;
		};
		const cp1252 = Uint8Array.from([
			0x93, 0x4f, 0x64, 0x69, 0x6c, 0x65, 0x92, 0x73, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x94, 0x20,
			0x97, 0x20, 0x33, 0x20, 0x80
		]);
		for (const [b, encoding] of [
			[enc.encode(words), 'utf-8'],
			[enc.encode(`\ufeff${words}`), 'utf-8'],
			[utf16(true, true), 'utf-16le'],
			[utf16(false, true), 'utf-16be'],
			[utf16(true, false), 'utf-16le'],
			[utf16(false, false), 'utf-16be'],
			[cp1252, 'windows-1252']
		] as const) {
			expect(detectEncoding(b)).toBe(encoding);
			expect(decodeText(b)).toBe(words);
		}
		expect(decodeText(enc.encode('a\r\nb\rc\n'))).toBe('a\nb\nc\n');
	});
});

describe('one Markdown file', () => {
	it('is cut by its headings and breaks, with its front matter read', async () => {
		const out = await book(
			'---\ntitle: "The Salt: Road"\nauthor: Mara Example\ndraft: 3\n---\n\n# Chapter 1: Fog\n\nIt *began*.\n\n***\n\nThen **salt**.\n\n#\n\nLast.\n\n# Chapter 2\n\n## Rope\n\n- a\n- b\n\n---\n'
		);
		expect([out.title, out.author]).toEqual(['The Salt: Road', 'Mara Example']);
		expect(outline(out.sections)).toEqual([
			[
				'chapter# Fog',
				[
					['scene', 'It began.'],
					['scene', 'Then salt.'],
					['scene', 'Last.']
				]
			],
			['chapter# Rope', 'ab']
		]);
		expect(out.notices).toEqual([
			{
				kind: 'left-out',
				where: '',
				message: "Details above a file's text were left out, except its title and author.",
				count: 1
			}
		]);
	});

	it('goes by its one first heading for a title', async () => {
		const out = await book('# The Salt Road\n\n## Fog\n\nx\n\n## Salt\n\ny\n');
		expect(out.title).toBe('The Salt Road');
		expect(outline(out.sections)).toEqual([
			['chapter Fog', 'x'],
			['chapter Salt', 'y']
		]);
	});

	it('with no headings is one chapter with its scenes', async () => {
		expect(outline((await book({ 'the-oar.md': 'a\n\n* * *\n\nb' })).sections)).toEqual([
			[
				'chapter The oar',
				[
					['scene', 'a'],
					['scene', 'b']
				]
			]
		]);
	});

	it('keeps footnotes at the end of their scene, and code as it was', async () => {
		const out = await book(
			'# Fog\n\nOne[^a] and `[^a]`.\n\n***\n\nTwo[^b].\n\n[^a]: First *note*.\n[^b]: Second\n    goes on.\n[^c]: Nobody calls this.\n'
		);
		expect(outline(out.sections)).toEqual([
			[
				'chapter Fog',
				[
					['scene', 'One[1] and [^a].', '[1] First note.'],
					['scene', 'Two[2].', '[^c]: Nobody calls this.', '[2] Second goes on.']
				]
			]
		]);
	});

	it('is never read as HTML', async () => {
		const out = await book(
			'<script>steal()</script>\n\n<div onclick="x()">\nIn a <b>box</b>\n</div>\n\nA <i>slanted</i> <span style="x">word</span><br>next, H<sub>2</sub>, <a href="javascript:x">press</a> <a href="https://example.com">go</a>, <Merrow> and <!-- hush --> 3 < 4.\n\n<img src="https://example.com/t.gif" onerror="x()">'
		);
		const { content } = out.sections[0].body;
		expect(content!.map(plain)).toEqual([
			'In a box',
			'A slanted word\nnext, H2, press go, <Merrow> and  3 < 4.',
			'https://example.com/t.gif'
		]);
		expect(content!.flatMap(hrefs)).toEqual(['https://example.com', 'https://example.com/t.gif']);
		expect(out.notices.map((n) => n.message)).toEqual([
			'HTML tags were taken out and their words kept.',
			'Scripts, styles and comments in HTML were left out.',
			'Links with an address that cannot be kept are now text.',
			'Pictures on other sites are now links to them.'
		]);
	});

	it('keeps words that look like link definitions but are not', async () => {
		const out = await book(
			'[Mara]: Hello.\n\n[tide]: https://example.com/tide\n\nSee [tide] and [the bell][bell].\n\n[bell]: https://example.com/bell "Bell"'
		);
		expect(out.sections[0].body.content!.map(plain)).toEqual([
			'[Mara]: Hello.',
			'See tide and the bell.'
		]);
		expect(out.sections[0].body.content!.flatMap(hrefs)).toEqual([
			'https://example.com/tide',
			'https://example.com/bell'
		]);
	});
});

describe('plain text', () => {
	it('is chapters by its lines, whether a paragraph is a line or many', async () => {
		const long =
			'The harbor kept its own hours and nobody on the quay had ever thought to ask it why.';
		const broken = `CHAPTER ONE\n\nThe harbor kept its own hours and nobody on the quay\nhad ever thought to ask it why, or not so far as\nanybody said.\n\nShe left.\n\n\n\n          * * *\n\nShe came back again before the bell had rung for four\nand found it gone.\n\nCHAPTER TWO\n\nEnd *of it*.\n`;
		expect(outline((await book({ 'a.txt': broken })).sections)).toEqual([
			[
				'chapter#',
				[
					[
						'scene',
						'The harbor kept its own hours and nobody on the quay had ever thought to ask it why, or not so far as anybody said.',
						'She left.'
					],
					['scene', 'She came back again before the bell had rung for four and found it gone.']
				]
			],
			['chapter#', 'End *of it*.']
		]);
		const lines = `Chapter 1\n${long}\n${long}\n${long}\n${long}\n${long}\n${long}\n\n${long}\nChapter 2\n${long}\n`;
		const out = outline((await book({ 'a.txt': lines })).sections) as [string, string[][]][];
		expect(out.map((s) => s[0])).toEqual(['chapter#', 'chapter#']);
		expect(out[0][1].map((s) => s.length)).toEqual([7, 2]);
	});
});

describe('a folder of files', () => {
	it('is a chapter a file, in parts by folder, in order', async () => {
		const out = await book({
			'Salt Road/10-the-bell.md': 'ten',
			'Salt Road/Part One/2 - Rope.md':
				'# The Rope\n\n![A knot](../img/knot.png)\n\n![](https://example.com/x.png)\n\n![gone](no.png)',
			'Salt Road/Part One/1.md': 'one',
			'Salt Road/img/knot.png': PNG,
			'Salt Road/notes.docx': 'x'
		});
		expect(out.title).toBe('Salt Road');
		expect(outline(out.sections)).toEqual([
			['chapter The bell', 'ten'],
			[
				'part#',
				[
					['chapter#', 'one'],
					['chapter The Rope', 'https://example.com/x.png', 'gone (no.png)']
				]
			]
		]);
		expect(out.files.map((f) => f.name)).toEqual(['knot.png']);
		expect(out.notices.map((n) => n.kind).sort()).toEqual(['changed', 'left-out', 'missing']);
	});

	it('is scenes in chapters when the folders are chapters', async () => {
		const out = await book({ 'Chapter 1/a.md': 'x', 'Chapter 1/b.md': 'y', 'Chapter 2/a.md': 'z' });
		expect(outline(out.sections)).toEqual([
			[
				'chapter#',
				[
					['scene A', 'x'],
					['scene B', 'y']
				]
			],
			['chapter#', [['scene A', 'z']]]
		]);
	});

	it('is parts of chapters of scenes when folders are in folders', async () => {
		const out = await book({
			'Salt Road/Part One/Chapter 1/Scene 1.md': 'one',
			'Salt Road/Part One/Chapter 1/Scene 2.md': 'two',
			'Salt Road/Part One/Chapter 2/Scene 1.md': 'three',
			'Salt Road/The Ebb/03 The Lamp/a.md': 'four',
			'Salt Road/The Ebb/z.md': 'five',
			'Salt Road/Zuletzt.md': 'six'
		});
		expect(outline(out.sections)).toEqual([
			[
				'part#',
				[
					[
						'chapter#',
						[
							['scene Scene 1', 'one'],
							['scene Scene 2', 'two']
						]
					],
					['chapter#', [['scene Scene 1', 'three']]]
				]
			],
			[
				'part The Ebb',
				[
					['chapter The Lamp', [['scene A', 'four']]],
					['chapter Z', 'five']
				]
			],
			['chapter Zuletzt', 'six']
		]);
	});

	it('that this app exported comes back as it was', async () => {
		const was = fullBook();
		const made = await exportMarkdown(was, { layout: 'folder' });
		const m = await readManuscript(openZip(made.bytes));
		const out = splitManuscript(m);
		checkBook(out);
		expect([out.title, out.author]).toEqual([was.title, was.author]);
		const shape = (list: BookSection[]): unknown[] =>
			list
				.filter((s) => s.included)
				.map((s) => [
					s.kind,
					s.role,
					s.title,
					s.role ? false : s.numbered && s.kind !== 'scene' && s.kind !== 'matter',
					shape(s.children)
				]);
		expect(shape(out.sections)).toEqual(shape(was.sections));
		const texts = (list: BookSection[]) =>
			sectionsOf(list)
				.filter((s) => s.included)
				.map((s) => plain(s.body).replace(/\s+/g, ' ').trim());
		expect(texts(out.sections)).toEqual(texts(was.sections));
		expect(out.files.length).toBeGreaterThan(0);
	});

	it('is pages under their folders, with links between them', async () => {
		const out = await pages({
			'bible/index.md':
				'# Home\n\n[Mara](people/mara%20vell.md#Early%20life) and [[Tomas]] and [[Odile|her]] and [map](files/map.pdf)',
			'bible/people/mara vell.md':
				'---\ntitle: Mara Vell\naliases: [The clerk, Mar]\ntype: Character\nage: 41\nboss: "[[tomas|Tom]]"\nship: "[[The Merrow]]"\ntags: [clerk, "harbor, low"]\n---\nSee [the ship](../ships/merrow.md) and [home](../index.md)[^1].\n\n[^1]: Gone.',
			'bible/people/people.md': 'Everybody.',
			'bible/people/crew/tomas.md': '![[knot.png]] [[mara vell#Life|Mara]] [bad](javascript:x)',
			'bible/files/map.pdf': '%PDF',
			'bible/pics/knot.png': PNG
		});
		expect(out.pages.map((p) => [p.path, p.parent, p.title])).toEqual([
			['index', null, 'Home'],
			['people/people', null, 'People'],
			['people/crew', 'people/people', 'Crew'],
			['people/crew/tomas', 'people/crew', 'Tomas'],
			['people/mara vell', 'people/people', 'Mara Vell']
		]);
		expect(hrefs(out.pages[0].body)).toEqual([
			'import-page:people/mara vell#early-life',
			'import-page:people/crew/tomas',
			'import-page:Odile',
			'import:map.pdf'
		]);
		expect(hrefs(out.pages[3].body)).toEqual([
			'import:knot.png',
			'import-page:people/mara vell#life'
		]);
		expect(out.planned).toEqual(['Odile', 'The Merrow', 'ships/merrow']);
		expect(out.pages.map((p) => !!p.details)).toEqual([false, false, false, false, true]);
		expect(out.pages[4].details).toEqual({
			aliases: ['The clerk', 'Mar'],
			template: 'Character',
			fields: [
				{ name: 'age', value: '41' },
				{ name: 'boss', value: 'tomas', link: 'people/crew/tomas' },
				// Nobody has written that page, so it stays as words.
				{ name: 'ship', value: '[[The Merrow]]' },
				{ name: 'tags', value: 'clerk\nharbor, low' }
			]
		});
		const mara = out.pages[4].body.content!;
		expect(mara.map((b) => [b.type, plain(b)])).toEqual([
			['paragraph', 'See the ship and home[1].'],
			['horizontalRule', ''],
			['paragraph', '[1] Gone.']
		]);
	});
});

describe('files that mean harm', () => {
	it('are read in good time, whatever they repeat', async () => {
		const bits = [
			'*a ',
			'_',
			'[',
			'[a](',
			'![',
			'<b>',
			'<a ',
			'`',
			'> ',
			'- ',
			'1. ',
			'[[',
			'|',
			'|a|b|\n',
			'\\',
			'<!--',
			'<div>',
			'&',
			'[^1]',
			'***a',
			'# ',
			'<script>',
			'~~',
			'    ',
			'\n<details>\n<summary>x</summary>\n\n',
			'\n<!-- preston:columns -->\n\n',
			'[x]: y\n',
			'---\n'
		];
		for (const bit of bits) {
			const from = performance.now();
			await book({
				'a.md': `${bit.repeat(4000)}x`,
				'b.md': `${bit}x\n\n`.repeat(1000),
				'c.md': `${bit}x\n`.repeat(1000)
			});
			expect(performance.now() - from, JSON.stringify(bit)).toBeLessThan(5000);
		}
	}, 100_000);

	it('are refused or left out', async () => {
		expect(() => given([{ path: '../a.md', bytes: PNG }])).toThrow(ImportError);
		expect(() => given([{ path: 'C:\\a.md', bytes: PNG }])).toThrow(ImportError);
		expect(() => openZip(zip({ '/etc/a.md': 'x' }))).toThrow(/outside/);
		await expect(book({ 'a.png': PNG })).rejects.toThrow(/no Markdown/);
		await expect(book({ 'a.md': new Uint8Array(100) })).rejects.toThrow(/no text/);
		const out = await book(
			'![x](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9IngoKSI+PC9zdmc+) ![y](data:image/png;base64,iVBORw0KGgoBAgM=) ![z](../../../etc/passwd)'
		);
		expect(out.files.map((f) => [f.name, f.mime])).toEqual([['image-1.png', 'image/png']]);
	});

	it('of odd front matter lose nothing', () => {
		expect(readFrontMatter('---\nIt was dark.\n---\nx').fields).toEqual([]);
		expect(
			readFrontMatter('---\na: "x: \\"y\\""\nb:\n  - one\n  - two\nc: [p, "q, r"] \n---\nz')
		).toEqual({
			fields: [
				['a', 'x: "y"'],
				['b', 'one\ntwo'],
				['c', 'p\nq, r']
			],
			body: 'z'
		});
	});
});

describe('a long file', () => {
	it('of 200,000 words is read in a few seconds', async () => {
		const p =
			'The harbor *kept* its own hours, and nobody on the **quay** had ever asked it why not.';
		const text = Array.from({ length: 12_500 }, (_, i) =>
			i % 400 ? p : `# Chapter ${i / 400 + 1}`
		).join('\n\n');
		const from = performance.now();
		const out = await book(text);
		expect(performance.now() - from).toBeLessThan(8000);
		expect(out.sections).toHaveLength(32);
		expect(out.sections.every((s) => s.numbered)).toBe(true);
	}, 30_000);
});

describe('no word is lost', () => {
	it('from files put together at random', async () => {
		const PIECES = [
			'*',
			'**',
			'_',
			'`',
			'~~',
			'\n\n',
			'\n\n',
			'\n',
			'\n# ',
			'\n## ',
			'\n- ',
			'\n    - ',
			'\n1. ',
			'\n> ',
			'\n```\n',
			'\n***\n',
			'\n---\n',
			'\n| a | b |\n|---|---|\n| ',
			' | ',
			'[',
			'](https://example.com)',
			'](x.md)',
			'![',
			'](no.png)',
			'[[',
			']]',
			'[^1]',
			'\n[^1]: ',
			'\n[ref]: ',
			'[ref]',
			'<b>',
			'</b>',
			'\n<div>\n',
			'\n</div>\n',
			'<br>',
			'\n<details>\n<summary>',
			'</summary>\n\n',
			'\n\n</details>\n',
			'\n> [!NOTE]\n> ',
			'\n<!-- preston:columns -->\n\n',
			'\n\n<!-- preston:column -->\n\n',
			'\n\n<!-- preston:end -->\n',
			'\\',
			'<u>',
			'</u>',
			'- [ ] ',
			'\t',
			'    ',
			' ',
			' ',
			'<sup>',
			'</sup>',
			'&amp;',
			'\n<',
			'<k>'
		];
		const lost: string[] = [];
		let seed = 99;
		const pick = (n: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return Math.floor((seed / 2 ** 32) * n);
		};
		for (let i = 0; i < 1500; i++) {
			let src = '';
			const words = 4 + pick(30);
			for (let k = 0; k < words; k++) src += pick(3) ? PIECES[pick(PIECES.length)] : ` w${k}x `;
			src += ' end';
			const at = JSON.stringify(src);
			const wanted = src.match(/w\d+x/g) ?? [];
			const one = await book({ 'a.md': src });
			const many = await pages({ 'low/a.md': src });
			for (const made of [one, many]) {
				const missing = wanted.filter((w) => !JSON.stringify(made).includes(w));
				if (missing.length) lost.push(`${i}: ${missing} of ${at}`);
			}
		}
		expect(lost.slice(0, 5)).toEqual([]);
		expect(lostWords('a b', 'a')).toEqual(['b']);
	}, 90_000);
});
