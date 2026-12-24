import JSZip from 'jszip';
import { expect, test } from 'vitest';
import { pngOf } from './fixture';
import { makeFile, type Format } from './files';
import { Job, type Question } from './job';
import { readMarkdown } from '../docs/markdownBody';

const [house, roof, tiles, pic, pdf, voice] = [1, 2, 3, 4, 5, 6].map(
	(n) => `00000000-0000-4000-8000-00000000000${n}`
);

const ROOF = `See [the tiles](/notes?note=${tiles}) and [a site](https://example.com/?a=1&b=2), not [this](javascript:alert(1)).

# Work

- one
- two
  1. deeper

3. three
4. four

- [x] done
- [ ] not yet

| Part | Price |
|---|--:|
| Tile | **2** |

> [!WARNING]
> Slippery

\`\`\`mermaid
graph TD; A-->B
\`\`\`

\`\`\`
<script>alert(1)</script>
\`\`\`

Area is $\`a^2\`$ & <b>more</b>.

![A <tile>](/api/v1/notebooks/x/attachments/${pic}/file)

![Far](https://example.com/far.png)`;

async function exported(more: (z: JSZip) => void = () => {}) {
	const zip = new JSZip();
	const row = (id: string, fields: object, path = '') => ({ id, path, fields });
	zip.file(
		'preston.json',
		JSON.stringify({
			name: 'House & home',
			rows: {
				subnotebook: [row(house, { name: 'House', sort_key: 'a0' })],
				note: [
					row(
						tiles,
						{ title: 'Tiles', parent_id: roof, subnotebook_id: house, sort_key: 'a0' },
						'House/Roof/Tiles.md'
					),
					row(
						roof,
						{ title: 'Roof <1>', subnotebook_id: house, sort_key: 'a1', tags: ['repair'] },
						'House/Roof.md'
					)
				],
				note_field: [row('f', { note_id: roof, name: 'Due', value: 'in spring', sort_key: 'a' })],
				note_attachment: [
					row(pic, { note_id: roof, filename: 'tile.png' }, 'House/Roof.files/tile.png'),
					row(voice, { note_id: tiles, filename: 'said.webm' }, 'House/Roof/Tiles.files/said.webm'),
					row(pdf, { note_id: tiles, filename: 'Bill.pdf' }, 'House/Roof/Tiles.files/Bill.pdf')
				]
			}
		})
	);
	zip.file('House/Roof.md', `---\ntitle: "Roof <1>"\n---\n\n${ROOF}`);
	zip.file(
		'House/Roof/Tiles.md',
		`Red. Back to [the roof](../Roof.md#p=1).\n\n[Said](/api/v1/notebooks/x/attachments/${voice}/file "Audio")`
	);
	zip.file('House/Roof.files/tile.png', pngOf());
	zip.file('House/Roof/Tiles.files/Bill.pdf', '%PDF');
	zip.file('House/Roof/Tiles.files/said.webm', 'said');
	more(zip);
	return zip.generateAsync({ type: 'uint8array' });
}

const make = async (format: Format, zip: Uint8Array) =>
	makeFile(
		zip,
		format,
		new Job({
			signal: new AbortController().signal,
			onProgress: () => {},
			ask: async (question) => {
				const q = question as Question;
				if (q.ask === 'markdown') return readMarkdown(q.source);
				if (q.ask === 'diagram') return '<svg fill="var(--accent)"></svg>';
				return { mime: 'image/png', bytes: q.bytes, width: 40, height: 20 };
			}
		})
	);

test('notes become web pages that lead to one another, and nothing in them runs', async () => {
	const made = await make('html', await exported());
	expect(made.name).toBe('House & home, web pages.zip');
	const zip = await JSZip.loadAsync(made.bytes);
	expect(
		Object.keys(zip.files)
			.filter((p) => !p.endsWith('/'))
			.sort()
	).toEqual([
		'House/Roof.files/tile.png',
		'House/Roof.html',
		'House/Roof/Tiles.files/Bill.pdf',
		'House/Roof/Tiles.files/said.webm',
		'House/Roof/Tiles.html',
		'index.html'
	]);
	const index = await zip.file('index.html')!.async('string');
	expect(index).toContain(
		'<h2>House</h2><ul><li><a href="House/Roof.html">Roof &#60;1&#62;</a><ul><li><a href="House/Roof/Tiles.html">Tiles</a></li></ul></li></ul>'
	);
	const page = await zip.file('House/Roof.html')!.async('string');
	for (const has of [
		'<a href="Roof/Tiles.html">the tiles</a>',
		'href="https://example.com/?a=1&#38;b=2"',
		'<ol start="3">',
		'<input type="checkbox" disabled checked>',
		'<td style="text-align:right">',
		'<aside class="warning">',
		'&#60;script&#62;',
		'<math',
		'src="Roof.files/tile.png" alt="A &#60;tile&#62;"',
		'<a href="https://example.com/far.png">Far</a>',
		'fill%3D%22%232563eb%22',
		'<th>Due</th><td>in spring</td>',
		'#repair'
	])
		expect(page).toContain(has);
	expect(page).not.toMatch(/<script|javascript:|src="https?:/);
	const under = await zip.file('House/Roof/Tiles.html')!.async('string');
	expect(under).toContain('href="../Roof.html"');
	expect(under).toContain('href="Tiles.files/Bill.pdf"');
	expect(under).toContain('<audio controls preload="none" src="Tiles.files/said.webm">');
});

test('to be printed they are one page, with the pictures in it', async () => {
	const made = await make('print', await exported());
	const page = new TextDecoder().decode(made.bytes);
	expect(made.name).toBe('House & home.html');
	expect(page).toContain('src="data:image/png;base64,');
	expect(page).toContain(`<a href="#n-${tiles}">the tiles</a>`);
	expect(page).toContain(`<article id="n-${tiles}">`);
});

test('a Word file has lists, tables, links and pictures, as XML that holds together', async () => {
	const made = await make('word', await exported());
	expect(made.name).toBe('House & home.docx');
	const zip = await JSZip.loadAsync(made.bytes);
	const part = (name: string) => zip.file(name)!.async('string');
	const doc = await part('word/document.xml');
	for (const has of [
		'<w:pStyle w:val="Heading1"/>',
		'<w:numId w:val="1"/>',
		'\u2612',
		'<w:hyperlink w:anchor="n00000000000040008000000000000003">',
		'<w:pageBreakBefore/>',
		'&#60;script&#62;',
		'<a:blip r:embed='
	])
		expect(doc).toContain(has);
	expect(await part('word/numbering.xml')).toContain('<w:startOverride w:val="3"/>');
	const rels = await part('word/_rels/document.xml.rels');
	expect(rels).toContain('Target="https://example.com/?a=1&#38;b=2" TargetMode="External"');
	expect(rels).not.toContain('javascript');
	expect(zip.file('word/media/image1.png')).toBeTruthy();
	for (const name of Object.keys(zip.files).filter((p) => /\.(?:xml|rels)$/.test(p)))
		expect(balanced(await part(name)), name).toBe('');
	const used = [...doc.matchAll(/r:(?:id|embed)="([^"]+)"/g)].map((m) => m[1]);
	for (const id of used) expect(rels).toContain(`Id="${id}"`);
});

/** The first tag that is not closed as it was opened, or nothing. */
function balanced(xml: string): string {
	const open: string[] = [];
	for (const [tag, end, name, , self] of xml.matchAll(/<(\/?)([\w:]+)((?:\s[^<>]*?)?)(\/?)>/g)) {
		if (self) continue;
		if (!end) open.push(name);
		else if (open.pop() !== name) return tag;
	}
	return open.join();
}
