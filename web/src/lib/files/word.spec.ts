import { describe, expect, it } from 'vitest';
import { inflate, readZip } from '../import/zip';
import { zip } from '../import/zipFixture';
import { openParts } from './office';
import { drawing, HEAD, p, rels, WORD, wordFile } from './officeFixture';
import { pictureOf, safeAddress, safeWord, WORD_LIMITS } from './word';
import { walk } from './xml';

/** The beginning of a PNG of this size, which is as much as is looked at. */
function png(width: number, height: number) {
	const b = new Uint8Array(33);
	b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
	new DataView(b.buffer).setUint32(16, width);
	new DataView(b.buffer).setUint32(20, height);
	return b;
}

/** What a made file holds, each part as text. */
async function parts(bytes: Uint8Array) {
	const out: Record<string, string> = {};
	for (const [name, entry] of readZip(bytes))
		out[name] = new TextDecoder().decode(await inflate(bytes, entry, 1 << 30));
	return out;
}

describe('a Word file made ready', () => {
	it('has what is drawn and nothing else', async () => {
		const made = await parts(
			await safeWord(
				wordFile(
					p('Hello') + `<w:p>${drawing('rPic')}</w:p>`,
					[
						['rPic', 'image', 'media/a.png'],
						['rHead', 'header', 'header1.xml'],
						['rStyle', 'styles', 'styles.xml'],
						['rFont', 'fontTable', 'fontTable.xml'],
						['rAlt', 'aFChunk', 'other.html'],
						['rMacro', 'vbaProject', 'vbaProject.bin'],
						['rObject', 'oleObject', 'embeddings/a.bin'],
						['rNotes', 'comments', 'comments.xml']
					],
					{
						'word/media/a.png': png(4, 4),
						'word/header1.xml': `${HEAD}<w:hdr ${WORD}>${p('Top')}</w:hdr>`,
						'word/styles.xml': `${HEAD}<w:styles ${WORD}/>`,
						'word/fontTable.xml': '<w:fonts/>',
						'word/other.html': '<script>1</script>',
						'word/vbaProject.bin': 'x',
						'word/embeddings/a.bin': 'x',
						'word/comments.xml': '<w:comments/>'
					}
				)
			)
		);
		const names = Object.keys(made).filter((n) => !n.endsWith('.rels'));
		expect(names.sort()).toEqual([
			'[Content_Types].xml',
			'word/document.xml',
			'word/i2.png',
			'word/p2.xml',
			'word/p3.xml'
		]);
		const refers = made['word/_rels/document.xml.rels'];
		expect(refers.match(/Id="\w+"/g)).toEqual(['Id="rPic"', 'Id="rHead"', 'Id="rStyle"']);
		expect(made['word/document.xml']).toContain('Hello');
	});

	it('refers to nothing outside but links to pages and email', async () => {
		const made = await parts(
			await safeWord(
				wordFile(p('Hello'), [
					['a', 'hyperlink', 'https://example.test/a?b=1&amp;c=2', true],
					['b', 'hyperlink', 'mailto:kim@example.test', true],
					['c', 'hyperlink', 'javascript:alert(1)', true],
					['d', 'hyperlink', 'file:///etc/passwd', true],
					['e', 'image', 'https://example.test/a.png', true],
					['f', 'attachedTemplate', 'https://example.test/a.dotm', true],
					['g', 'aFChunk', 'https://example.test/a.html', true]
				])
			)
		);
		const refers = made['word/_rels/document.xml.rels'];
		expect(refers.match(/Id="\w+"/g)).toEqual(['Id="a"', 'Id="b"']);
		expect(refers).toContain('https://example.test/a?b=1&amp;c=2');
	});

	it('refuses more than its limits, by what is really in it', async () => {
		const small = { ...WORD_LIMITS, elements: 50 };
		await expect(safeWord(wordFile(p('a').repeat(20)), small)).rejects.toThrow('large');
		await expect(safeWord(wordFile(p('a').repeat(5)), small)).resolves.toBeTruthy();
		const deep = `${'<w:sdt>'.repeat(200)}${'</w:sdt>'.repeat(200)}`;
		await expect(safeWord(wordFile(deep))).rejects.toThrow('large');
		const file = wordFile(p('a'.repeat(5_000)));
		for (const limit of ['file', 'part', 'all', 'xml'])
			await expect(safeWord(file, { ...WORD_LIMITS, [limit]: 300 }), limit).rejects.toThrow(
				'large'
			);
	});

	it('counts a list for each that uses it, and a style for each it is linked to', async () => {
		const file = (kind: string, xml: string) =>
			wordFile(p('a'), [['r', kind, 'a.xml']], {
				'word/a.xml': `${HEAD}<w:x ${WORD}>${xml}</w:x>`
			});
		const levels = `<w:abstractNum w:abstractNumId="1">${'<w:lvl/>'.repeat(9)}</w:abstractNum>`;
		const uses = '<w:num><w:abstractNumId w:val="1"/></w:num>';
		await expect(safeWord(file('numbering', levels + uses.repeat(1_000)))).rejects.toThrow('large');
		await expect(safeWord(file('numbering', levels + uses.repeat(100)))).resolves.toBeTruthy();
		const style = `<w:style w:styleId="a">${'<w:pPr/>'.repeat(300)}</w:style>`;
		const linked = '<w:style><w:link w:val="a"/></w:style>';
		await expect(safeWord(file('styles', style + linked.repeat(100)))).rejects.toThrow('large');
	});

	it('refuses very many links to very many addresses', async () => {
		const many = Array.from({ length: 5_000 }, (_, i) => i);
		const file = wordFile(
			many.map((i) => `<w:hyperlink r:id="r${i}"/>`).join(''),
			many.map((i) => [`r${i}`, 'hyperlink', `https://example.test/${i}`, true])
		);
		await expect(safeWord(file)).rejects.toThrow('large');
	});

	it('leaves out a picture with too many pixels', async () => {
		const made = await safeWord(
			wordFile(p('a'), [['r', 'image', 'a.png']], { 'word/a.png': png(60_000, 60_000) })
		);
		expect(Object.keys(await parts(made)).some((n) => n.endsWith('.png'))).toBe(false);
	});

	it('says when it is locked, no Word file, or has a document type', async () => {
		const locked = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
		await expect(safeWord(locked)).rejects.toThrow('password');
		await expect(safeWord(zip({ 'a.txt': 'hello' }))).rejects.toThrow('unreadable');
		const file = zip({
			'_rels/.rels': rels([['r', 'officeDocument', 'word/document.xml']]),
			'word/document.xml': `${HEAD}<!DOCTYPE a [<!ENTITY a "b">]><w:document ${WORD}/>`
		});
		await expect(safeWord(file)).rejects.toThrow('unreadable');
	});
});

describe('reading XML', () => {
	const count = (xml: string) => {
		let n = 0;
		walk(xml, { open: () => void n++ });
		return n;
	};

	it('ends comments and the like where a browser does, so nothing is hidden in them', () => {
		expect(count('<a><!--><![CDATA[ --><b/><b/><!-- ]]> --></a>')).toBe(3);
		expect(count('<a><?x > <![CDATA[ ?><b/><b/><?y ]]> ?></a>')).toBe(3);
		expect(() => count('<a><!x <b/></a>')).toThrow('unreadable');
	});
});

describe('the limits on a file', () => {
	it('hold for all its parts together', async () => {
		const read = openParts(zip({ a: 'x'.repeat(600), b: 'x'.repeat(600) }), {
			file: 5_000,
			part: 700,
			all: 1_000
		});
		expect((await read.read('a'))!.length).toBe(600);
		await expect(read.read('b')).rejects.toThrow('large');
	});
});

describe('addresses and pictures', () => {
	it('knows a link by where it leads', () => {
		expect(safeAddress('HTTPS://Example.test')).toBe('https://example.test/');
		for (const bad of [
			'java\tscript:alert(1)',
			' javascript:1',
			'data:text/html,a',
			'/a',
			'blob:x'
		])
			expect(safeAddress(bad), bad).toBeNull();
	});

	it('knows a picture by its first bytes', () => {
		expect(pictureOf(png(3, 5))).toEqual({ mime: 'image/png', width: 3, height: 5 });
		const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 7, 0, 9, 1];
		expect(pictureOf(new Uint8Array(jpeg))).toEqual({ mime: 'image/jpeg', width: 9, height: 7 });
		expect(pictureOf(new TextEncoder().encode('<svg onload="a()"/>'))).toBeNull();
		expect(pictureOf(new Uint8Array([0xff, 0xd8]))).toBeNull();
	});
});
