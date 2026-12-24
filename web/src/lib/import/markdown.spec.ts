import { describe, expect, it } from 'vitest';
import { given, openZip, type SourceFile } from './archive';
import { checkNotes, hrefs, lostWords } from './checking';
import { ImportError } from './common';
import { decodeText, detectEncoding } from './encoding';
import { readFrontMatter } from './frontMatter';
import { importMarkdownNotes } from './markdown';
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

async function notes(all: Record<string, string | Uint8Array>) {
	const out = await importMarkdownNotes(files(all));
	checkNotes(out);
	return out;
}
/** One note of one file. */
async function note(text: string, path = 'a.md') {
	const out = await notes({ [path]: text });
	return { ...out, note: out.notes[0], content: out.notes[0].body.content! };
}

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
	it('is a note, with its front matter and its first heading read', async () => {
		const out = await note(
			'---\ntitle: "The Salt: Road"\nplace: Harbor\n---\n\n# Fog\n\nIt *began*.\n\n***\n\n- a\n- b\n'
		);
		expect(out.note.title).toBe('The Salt: Road');
		expect(out.note.details?.fields).toEqual([{ name: 'place', value: 'Harbor' }]);
		expect(out.content.map((b) => [b.type, plain(b)])).toEqual([
			['heading', 'Fog'],
			['paragraph', 'It began.'],
			['horizontalRule', ''],
			['bulletList', 'ab']
		]);
		const named = await note('# The Salt Road\n\n## Fog\n\nx\n');
		expect(named.note.title).toBe('The Salt Road');
		expect(named.content.map(plain)).toEqual(['Fog', 'x']);
		expect((await note('x', '03-the_oar.md')).note.title).toBe('The oar');
	});

	it('keeps footnotes at its end, and code as it was', async () => {
		const out = await note(
			'One[^a] and `[^a]`.\n\nTwo[^b].\n\n[^a]: First *note*.\n[^b]: Second\n    goes on.\n[^c]: Nobody calls this.\n'
		);
		expect(out.content.map(plain)).toEqual([
			'One[1] and [^a].',
			'Two[2].',
			'[^c]: Nobody calls this.',
			'',
			'[1] First note.',
			'[2] Second goes on.'
		]);
		expect(out.notices.map((n) => n.message)).toEqual([
			'Footnotes were moved to the end of the note.'
		]);
	});

	it('is never read as HTML', async () => {
		const out = await note(
			'<script>steal()</script>\n\n<div onclick="x()">\nIn a <b>box</b>\n</div>\n\nA <i>slanted</i> <span style="x">word</span><br>next, H<sub>2</sub>, <a href="javascript:x">press</a> <a href="https://example.com">go</a>, <Merrow> and <!-- hush --> 3 < 4.\n\n<img src="https://example.com/t.gif" onerror="x()">'
		);
		const { content } = out;
		expect(content.map(plain)).toEqual([
			'In a box',
			'A slanted word\nnext, H2, press go, <Merrow> and  3 < 4.',
			'https://example.com/t.gif'
		]);
		expect(content.flatMap(hrefs)).toEqual(['https://example.com', 'https://example.com/t.gif']);
		expect(out.notices.map((n) => n.message)).toEqual([
			'HTML tags were taken out and their words kept.',
			'Scripts, styles and comments in HTML were left out.',
			'Links with an address that cannot be kept are now text.',
			'Pictures on other sites are now links to them.'
		]);
	});

	it('keeps words that look like link definitions but are not', async () => {
		const out = await note(
			'[Mara]: Hello.\n\n[tide]: https://example.com/tide\n\nSee [tide] and [the bell][bell].\n\n[bell]: https://example.com/bell "Bell"'
		);
		expect(out.content.map(plain)).toEqual(['[Mara]: Hello.', 'See tide and the bell.']);
		expect(out.content.flatMap(hrefs)).toEqual([
			'https://example.com/tide',
			'https://example.com/bell'
		]);
	});
});

describe('plain text', () => {
	it('is paragraphs, whether one is a line or many', async () => {
		const long =
			'The harbor kept its own hours and nobody on the quay had ever thought to ask it why.';
		const broken = `The harbor kept its own hours and nobody on the quay\nhad ever thought to ask it why, or not so far as\nanybody said.\n\nShe left.\n\n\n\nShe came back again before the bell had rung for four\nand found it gone.\n\nEnd *of it*.\n`;
		expect((await note(broken, 'a.txt')).content.map(plain)).toEqual([
			'The harbor kept its own hours and nobody on the quay had ever thought to ask it why, or not so far as anybody said.',
			'She left.',
			'She came back again before the bell had rung for four and found it gone.',
			'End *of it*.'
		]);
		const lines = `${`${long}\n`.repeat(6)}\n${long}\n`;
		expect((await note(lines, 'a.txt')).content).toHaveLength(7);
	});
});

describe('a folder of files', () => {
	it('brings its pictures, and says what could not come', async () => {
		const out = await notes({
			'Salt Road/10-the-bell.md': 'ten',
			'Salt Road/Part One/2 - Rope.md':
				'# The Rope\n\n![A knot](../img/knot.png)\n\n![](https://example.com/x.png)\n\n![gone](no.png)',
			'Salt Road/Part One/1.md': 'one',
			'Salt Road/img/knot.png': PNG,
			'Salt Road/notes.docx': 'x'
		});
		expect(out.notes.map((p) => [p.path, p.parent, p.title])).toEqual([
			['10-the-bell', null, 'The bell'],
			['Part One', null, 'Part One'],
			['Part One/1', 'Part One', '1'],
			['Part One/2 - Rope', 'Part One', 'The Rope']
		]);
		expect(out.files.map((f) => f.name)).toEqual(['knot.png']);
		expect(out.notices.map((n) => n.kind).sort()).toEqual(['changed', 'left-out', 'missing']);
	});

	it('is notes under their folders, with links between them', async () => {
		const out = await notes({
			'wiki/index.md':
				'# Home\n\n[Mara](people/mara%20vell.md#Early%20life) and [[Tomas]] and [[Odile|her]] and [map](files/map.pdf)',
			'wiki/people/mara vell.md':
				'---\ntitle: Mara Vell\naliases: [The clerk, Mar]\ntype: Person\nage: 41\nboss: "[[tomas|Tom]]"\nship: "[[The Merrow]]"\ntags: [clerk, "harbor, low"]\n---\nSee [the ship](../ships/merrow.md) and [home](../index.md)[^1].\n\n[^1]: Gone.',
			'wiki/people/people.md': 'Everybody.',
			'wiki/people/crew/tomas.md': '![[knot.png]] [[mara vell#Life|Mara]] [bad](javascript:x)',
			'wiki/files/map.pdf': '%PDF',
			'wiki/pics/knot.png': PNG
		});
		expect(out.notes.map((p) => [p.path, p.parent, p.title])).toEqual([
			['index', null, 'Home'],
			['people/people', null, 'people'],
			['people/crew', 'people/people', 'crew'],
			['people/crew/tomas', 'people/crew', 'tomas'],
			['people/mara vell', 'people/people', 'Mara Vell']
		]);
		expect(hrefs(out.notes[0].body)).toEqual([
			'import-note:people/mara vell#early-life',
			'import-note:people/crew/tomas',
			'import-note:Odile',
			'import:map.pdf'
		]);
		expect(hrefs(out.notes[3].body)).toEqual([
			'import:knot.png',
			'import-note:people/mara vell#life'
		]);
		expect(out.planned).toEqual(['Odile', 'The Merrow', 'ships/merrow']);
		expect(out.notes.map((p) => !!p.details)).toEqual([false, false, false, false, true]);
		expect(out.notes[4].details).toEqual({
			aliases: ['The clerk', 'Mar'],
			template: 'Person',
			fields: [
				{ name: 'age', value: '41' },
				{ name: 'boss', value: 'tomas', link: 'people/crew/tomas' },
				// Nobody has written that note, so it stays as words.
				{ name: 'ship', value: '[[The Merrow]]' }
			],
			tags: ['clerk', 'harbor-low']
		});
		const mara = out.notes[4].body.content!;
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
			await notes({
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
		await expect(notes({ 'a.png': PNG })).rejects.toThrow(/no notes there/);
		await expect(notes({ 'a.md': new Uint8Array(100) })).rejects.toThrow(/no text/);
		const out = await note(
			'![x](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9IngoKSI+PC9zdmc+) ![y](data:image/png;base64,iVBORw0KGgoBAgM=) ![z](../../../etc/passwd)'
		);
		expect(out.files.map((f) => [f.name, f.mime])).toEqual([
			['image-1.svg', 'image/svg+xml'],
			['image-2.png', 'image/png']
		]);
		expect(new TextDecoder().decode(out.files[0].bytes)).not.toMatch(/onload/);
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
			i % 400 ? p : `# Part ${i / 400 + 1}`
		).join('\n\n');
		const from = performance.now();
		const out = await note(text);
		expect(performance.now() - from).toBeLessThan(8000);
		// The first heading is the note's title.
		expect(out.content).toHaveLength(12_499);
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
			const made = JSON.stringify(await notes({ 'low/a.md': src }));
			const missing = wanted.filter((w) => !made.includes(w));
			if (missing.length) lost.push(`${i}: ${missing} of ${at}`);
		}
		expect(lost.slice(0, 5)).toEqual([]);
		expect(lostWords('a b', 'a')).toEqual(['b']);
	}, 90_000);
});
