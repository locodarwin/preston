// Each app's export, made into a file of this app's own and read back out of that.
import type { JSONContent } from '@tiptap/core';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeFile } from '../export/files';
import { Job } from '../export/job';
import { readExport, type Exported, type ExportedNote } from '../export/source';
import { convert, ImportError, openPicked } from './index';
import { md5 } from './md5';
import { png, zip } from './zipFixture';

const enc = new TextEncoder();
type Files = Record<string, string | Uint8Array>;

async function brought(files: Files) {
	const made = await convert(
		await openPicked(
			Object.entries(files).map(([path, b]) => ({
				path,
				bytes: typeof b === 'string' ? enc.encode(b) : b
			}))
		)
	);
	const bytes = new Uint8Array(await made.zip.arrayBuffer());
	const out = await readExport(bytes);
	const rows = JSON.parse(new TextDecoder().decode((await out.bytes('preston.json'))!)).rows;
	const text = async (n: ExportedNote) => short(await out.text(n, async () => ({})), out, n);
	const all: Record<string, string> = {};
	for (const n of out.notes) all[`${'> '.repeat(n.depth)}${n.title}`] = await text(n);
	return { made, bytes, out, rows, all, said: made.notices.map((n) => n.message).join('\n') };
}

/** A text in short: what each block is, what is marked, and where links go. */
function short(n: JSONContent, from: Exported, note: ExportedNote): string {
	const inner = () =>
		(n.content ?? []).map((c) => short(c, from, note)).join(n.type === 'doc' ? '\n' : '');
	const to = (href: unknown) => {
		const at = from.target(note, String(href));
		return !at
			? 'nowhere'
			: 'note' in at
				? at.note.title
				: 'file' in at
					? at.file.split('/').pop()
					: at.href;
	};
	if (n.type === 'text') {
		let s = n.text!;
		for (const m of n.marks ?? [])
			s = m.type === 'link' ? `[${s}](${to(m.attrs!.href)})` : `${m.type}(${s})`;
		return s;
	}
	if (n.type === 'image') return `![${n.attrs!.alt ?? ''}](${to(n.attrs!.src)})`;
	if (n.type === 'taskItem') return `[${n.attrs!.checked ? 'x' : ' '}]${inner()}`;
	if (n.type === 'doc' || n.type === 'paragraph') return inner();
	return `<${n.type}${n.attrs?.kind ? ` ${n.attrs.kind}` : ''}${n.attrs?.level ?? ''}>${inner()}</>`;
}

describe('notes from', () => {
	it('an Obsidian vault keep their links, embeds, tags, dates and files', async () => {
		const { all, out, rows, made, said } = await brought({
			'Vault/.obsidian/app.json': '{}',
			'Vault/2024-01-05.md':
				'Saw [[Roof work|the roof]] and [[Nobody]]. #home/roof `#not`\n\n![[tile.png|300]]\n\n![[Roof work#Costs]]\n\n![[quote.pdf]]',
			'Vault/Jobs/Roof work.md':
				'---\ntags: [repair]\naliases: Roof\ncreated: 2023-05-06T07:08:09Z\ncost: 41\nsee: "[[2024-01-05]]"\n---\n==Soon==, $x^2$ for $5 and $6.\n\n> [!question]- Who?\n> Mara\n\n$$\na+b\n$$\n\nLast words ^abc123',
			'Vault/att/tile.png': png(2, 2),
			'Vault/att/quote.pdf': '%PDF',
			'Vault/att/unused.csv': 'a,b'
		});
		expect(made.name).toBe('Vault');
		expect(all['2024-01-05']).toBe(
			'Saw [the roof](Roof work) and Nobody. #home/roof code(#not)\n![](tile.png)\n[Roof work: Costs](Roof work)\n[quote.pdf](quote.pdf)'
		);
		expect(all['> Roof work']).toBe(
			'highlight(Soon), $code(x^2)$ for $5 and $6.\n<callout important>bold(Who?)Mara</>\n<codeBlock>a+b</>\nLast words'
		);
		const [day, roof] = ['2024-01-05', 'Roof work'].map((t) =>
			out.notes.find((n) => n.title === t)!
		);
		expect([day.tags, roof.tags, roof.aliases, roof.place]).toEqual([
			['home/roof'],
			['repair'],
			['Roof'],
			'Vault'
		]);
		expect(roof.fields).toEqual([
			{ name: 'cost', value: '41' },
			{ name: 'see', value: '2024-01-05' }
		]);
		const row = rows.note.find((r: { id: string }) => r.id === roof.id);
		expect(row.made).toBe('2023-05-06T07:08:09.000Z');
		expect(rows.file.map((f: { fields: { name: string } }) => f.fields.name)).toEqual([
			'unused.csv'
		]);
		expect(rows.folder.map((f: { fields: { name: string } }) => f.fields.name)).toEqual(['att']);
		expect(said).toMatch(/Links to notes that aren’t there/);
	});

	it('Evernote keep their files, lists, tags and dates, a notebook for each', async () => {
		const picture = png(3, 2);
		const hash = createHash('md5').update(picture).digest('hex');
		const enex = (title: string, body: string, more = '') =>
			`<?xml version="1.0"?><!DOCTYPE en-export SYSTEM "x"><en-export><note><title>${title}</title><content><![CDATA[<?xml version="1.0"?><!DOCTYPE en-note SYSTEM "x"><en-note>${body}</en-note>]]></content><created>20230506T070809Z</created><updated>20240506T070809Z</updated><tag>to do</tag>${more}</note></en-export>`;
		const { all, out, said, rows } = await brought({
			'Home.enex': enex(
				'Salt &amp; sand',
				`<div>One <b>bold</b><script>alert(1)</script></div><div><br/></div><div><en-todo checked="true"/>Done</div><div><en-todo/>Not</div><en-media type="image/png" hash="${hash}"/><ul style="--en-todo:true;"><li style="--en-checked:true;"><div>New</div></li></ul><a href="javascript:alert(1)">Bad</a><table><tr><td rowspan="2">a</td><td>b</td></tr><tr><td>c</td></tr></table>`,
				`<resource><data encoding="base64">${Buffer.from(picture).toString('base64')}</data><mime>image/png</mime><resource-attributes><file-name>Boat.png</file-name></resource-attributes></resource><resource><data encoding="base64">JVBERg==</data><mime>application/pdf</mime><resource-attributes><file-name>Bill.pdf</file-name></resource-attributes></resource>`
			),
			'Work.enex': enex('Other', 'x')
		});
		expect(out.notes.map((n) => n.place)).toEqual(['Home', 'Work']);
		expect(all['Salt & sand']).toBe(
			'One bold(bold)\n<taskList>[x]Done[ ]Not</>\n![](Boat.png)\n<taskList>[x]New</>\nBad\n<table><tableRow><tableCell>a</><tableCell>b</></><tableRow><tableCell>c</></></>'
		);
		expect(out.notes[0].files.map((f) => f.name).sort()).toEqual(['Bill.pdf', 'Boat.png']);
		expect(out.notes[0].tags).toEqual(['to-do']);
		expect([rows.note[0].made, rows.note[0].changed]).toEqual([
			'2023-05-06T07:08:09Z',
			'2024-05-06T07:08:09Z'
		]);
		expect(said).toMatch(/Scripts and styles were left out/);
	});

	it('Google Keep keep their lists, labels, pictures and what is pinned', async () => {
		const note = (more: object) =>
			JSON.stringify({
				isTrashed: false,
				isPinned: false,
				isArchived: false,
				title: '',
				createdTimestampUsec: 1700000000000000,
				userEditedTimestampUsec: 1700000001000000,
				...more
			});
		const { made, all, out, rows, said } = await brought({
			'takeout.zip': zip({
				'Takeout/Keep/a.json': note({
					title: 'Shop',
					isPinned: true,
					listContent: [
						{ text: 'Milk', isChecked: true },
						{ text: '<b>Eggs', isChecked: false }
					],
					labels: [{ name: 'Home' }]
				}),
				'Takeout/Keep/a.html': '<p>the same again',
				'Takeout/Keep/b.json': note({
					textContent: 'One\nTwo',
					attachments: [{ filePath: 'p.jpeg', mimetype: 'image/jpeg' }],
					isArchived: true
				}),
				'Takeout/Keep/p.jpg': png(2, 2),
				'Takeout/Keep/c.json': note({ title: 'Gone', textContent: 'x', isTrashed: true })
			})
		});
		expect(made.kind).toBe('keep');
		expect(all).toEqual({
			Shop: '<taskList>[x]Milk[ ]<b>Eggs</>',
			Untitled: 'One\nTwo\n![](p.jpg)'
		});
		expect(out.notes.find((n) => n.title === 'Shop')!.tags).toEqual(['Home']);
		const [shop, other] = ['Shop', ''].map(
			(t) => rows.note.find((r: { fields: { title: string } }) => r.fields.title === t).fields
		);
		expect([!!shop.pinned_at, !!other.archived_at, !!other.pinned_at]).toEqual([true, true, false]);
		expect(said).toMatch(/trash/);
	});

	it('Joplin keep their notebooks, links, tags and what is done', async () => {
		const id = (n: number) => String(n).padStart(32, '0');
		const item = (title: string, body: string, type: number, more: Record<string, string>) =>
			`${title}${body ? `\n\n${body}` : ''}\n\n${Object.entries(more)
				.map(([k, v]) => `${k}: ${v}`)
				.join('\n')}\ntype_: ${type}`;
		const jex = tar({
			[`${id(1)}.md`]: item('Home', '', 2, { id: id(1), parent_id: '' }),
			[`${id(2)}.md`]: item('Roof', '', 2, { id: id(2), parent_id: id(1) }),
			[`${id(3)}.md`]: item('Fix it', `See [this](:/${id(4)}) ![t](:/${id(5)})`, 1, {
				id: id(3),
				parent_id: id(2),
				is_todo: '1',
				todo_completed: '1700000000000',
				created_time: '2023-05-06T07:08:09.000Z'
			}),
			[`${id(4)}.md`]: item('Other', 'x', 1, { id: id(4), parent_id: id(1) }),
			[`${id(5)}.md`]: item('tile.png', '', 4, {
				id: id(5),
				mime: 'image/png',
				file_extension: 'png'
			}),
			[`${id(6)}.md`]: item('repair', '', 5, { id: id(6) }),
			[`${id(7)}.md`]: item('', '', 6, { id: id(7), note_id: id(3), tag_id: id(6) }),
			[`resources/${id(5)}.png`]: png(2, 2)
		});
		const { all, out, made } = await brought({ 'all.jex': jex });
		expect(made.kind).toBe('joplin');
		expect(all).toEqual({
			Other: 'x',
			Roof: '',
			'> Fix it': '<taskList>[x]Fix it</>\nSee [this](Other) ![t](tile.png)'
		});
		expect(out.notes.map((n) => n.place)).toEqual(['Home', 'Home', 'Home']);
		expect(out.notes.find((n) => n.title === 'Fix it')!.tags).toEqual(['repair']);
	});

	it('Notion keep their tree, their databases and the fields of those', async () => {
		const id = (n: number) => String(n).padStart(32, 'a');
		const inside = zip({
			[`Home ${id(1)}.md`]: `# Home\n\n[Tasks](Home%20${id(1)}/Tasks%20${id(2)}.csv) and [Roof](Home%20${id(1)}/Tasks%20${id(2)}/Roof%20${id(3)}.md)\n`,
			[`Home ${id(1)}/Tasks ${id(2)}.csv`]: '\ufeffName,Status\nRoof,Done\n',
			[`Home ${id(1)}/Tasks ${id(2)}_all.csv`]: '\ufeffName,Status\nRoof,Done\n"Sink, old",\n',
			[`Home ${id(1)}/Tasks ${id(2)}/Roof ${id(3)}.md`]:
				'# Roof\n\nStatus: Done\nTags: a, b\n\nIt leaks.\n'
		});
		const { all, out, made } = await brought({
			'Export.zip': zip({ 'Export-Part-1.zip': inside })
		});
		expect(made.kind).toBe('notion');
		expect(Object.keys(all)).toEqual(['Home', '> Tasks', '> > Roof']);
		expect(all['> Tasks']).toContain('[Roof](Roof)');
		expect(all['> Tasks']).toContain('Sink, old');
		expect(all['Home']).toContain('and [Roof](Roof)');
		const roof = out.notes.find((n) => n.title === 'Roof')!;
		expect([roof.fields, roof.tags]).toEqual([[{ name: 'Status', value: 'Done' }], ['a', 'b']]);
	});

	it('the wikis of Mila keep their tree, pictures and drawings', async () => {
		const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
		const row = (entity: string, id: string, fields: object) => ({
			entity,
			id,
			fields: { deleted_at: null, ...fields },
			clocks: {}
		});
		const { all, rows, out, said } = await brought({
			'mila.zip': zip({
				'manifest.json': JSON.stringify({
					format: 'mila-export',
					version: 1,
					workspace: { name: 'Work' }
				}),
				'workspace.json': JSON.stringify({
					rows: [
						row('project', u(1), { name: 'Roof' }),
						row('task', u(9), { title: 'x' }),
						row('page', u(2), {
							project_id: u(1),
							parent_id: null,
							title: 'Main',
							sort_key: 'a1',
							body: `[Tiles](/wiki?page=${u(3)}#red)\n\n<!-- mila:drawing ${u(5)} -->\n\n![t](/api/v1/workspaces/w/page-attachments/${u(4)}/file)`
						}),
						row('page', u(3), {
							project_id: u(1),
							parent_id: u(2),
							title: 'Tiles',
							sort_key: 'a0',
							body: 'x'
						}),
						row('page_attachment', u(4), { page_id: u(2), filename: 't.png' }),
						row('page_drawing', u(5), { page_id: u(2), name: 'Plan', grid: true, snap: true }),
						row('drawing_shape', u(6), {
							page_id: u(2),
							drawing_id: u(5),
							kind: 'image',
							box: { x: 0, y: 0, w: 1, h: 1 },
							image_id: u(4),
							sort_key: 'a0'
						})
					]
				}),
				[`attachments/${u(4)}/t.png`]: png(2, 2)
			})
		});
		expect(all).toEqual({ Main: '[Tiles](Tiles)\n<drawingEmbed></>\n![t](t.png)', '> Tiles': 'x' });
		expect(out.notes[0].place).toBe('Roof');
		expect(rows.drawing_shape[0].fields.image_id).toBe(rows.note_attachment[0].id);
		expect(rows.drawing_shape[0].fields.drawing_id).toBe(rows.note_drawing[0].id);
		expect(said).toMatch(/Tasks stay in Mila/);
	});

	it('a book from Daphne keep their order', async () => {
		const { all, said, made } = await brought({
			'High Ground.daphne.zip': zip({
				'daphne.json': '{"format":"daphne-book"}',
				'High Ground/book.json': '{}',
				'High Ground/book.md': '---\ntitle: "High Ground"\n---\n',
				'High Ground/Manuscript/01 The Tide/00 The Tide.md':
					'---\ntitle: "The Tide"\nkind: "part"\n---\n',
				'High Ground/Manuscript/01 The Tide/01 The harbor.md':
					'---\ntitle: "The harbor"\nkind: "scene"\n---\n\nFog. ![m](../../images/picture.png)\n',
				'High Ground/images/picture.png': png(2, 2)
			})
		});
		expect(made.kind).toBe('daphne');
		expect(all['> > The harbor']).toBe('Fog. ![m](picture.png)');
		expect(Object.keys(all)).toEqual(['High Ground', 'Manuscript', '> The Tide', '> > The harbor']);
		expect(said).toMatch(/compendium/);
	});

	it('HTML and Word files hold together, and nothing in them runs', async () => {
		const { all, bytes, out } = await brought({
			'site/page.html': `<html><head><title>My page</title><style>p{}</style></head><body onload="x()"><h2>Part</h2><p>a<p>b <a href="other.html#x">to</a><ol start=3><li>x<ul><li>y</ul><li>z</ol><details><summary>More</summary><svg><script>1</script></svg>in</details><pre><code class="language-js">a &lt; b\n</code></pre><iframe src="https://example.com/v"></iframe><img src="https://example.com/x.png" alt="far">`,
			'site/other.html': '<h1>Other</h1><blockquote>q</blockquote>',
			'site/bad.svg':
				'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>1</script><rect width="5" height="5"/></svg>'
		});
		expect(all['My page']).toBe(
			'<heading2>Part</>\na\nb [to](Other)\n<orderedList><listItem>x<bulletList><listItem>y</></></><listItem>z</></>\n<fold><foldTitle>More</>in</>\n<codeBlock>a < b</>\n[v](https://example.com/v)\n[far](https://example.com/x.png)'
		);
		expect(all.Other).toBe('<blockquote>q</>');
		const svg = out.otherFiles().find((p) => p.endsWith('bad.svg'))!;
		expect(new TextDecoder().decode((await out.bytes(svg))!)).not.toMatch(/script|onload/);

		// As a Word file, and back.
		const job = new Job({
			signal: new AbortController().signal,
			onProgress: () => {},
			ask: async () => null
		});
		const word = await makeFile(bytes, 'word', job);
		const back = await brought({ 'site.docx': word.bytes });
		expect(Object.keys(back.all)).toEqual(['site']);
		for (const has of [
			'<heading2>Part</>',
			'<listItem>x<bulletList><listItem>y',
			'[far](https://example.com/x.png)',
			'a < b',
			'<heading1>Other</>',
			'<heading1>My page</>'
		])
			expect(back.all.site).toContain(has);
	});

	it('files picked one by one go into no subnotebook', async () => {
		const { rows } = await brought({ 'a.md': 'x', 'b.txt': 'y' });
		expect(rows.subnotebook).toBeUndefined();
		expect(rows.note.every((r: { fields: { unfiled_by: string } }) => r.fields.unfiled_by)).toBe(
			true
		);
	});

	it('a text longer than a note goes on in others', async () => {
		const line = `${'word '.repeat(2000)}\n\n`;
		const { all } = await brought({ 'long.md': `# Long\n\n${line.repeat(100)}` });
		expect(Object.keys(all)).toEqual(['Long', '> Long, part 2']);
	});
});

describe('exports that mean harm', () => {
	const read = (path: string, content: string | Uint8Array) => brought({ [path]: content });
	it('are read in no more time than their size takes', async () => {
		const many = 100_000;
		const enex = (inside: string) =>
			`<en-export><note><title>x</title>${inside}</note></en-export>`;
		const files: Files = {
			'deep.html': '<div><ul><li><table><tr><td>'.repeat(many / 4),
			'open.html': '<b><a href="x"><p>x'.repeat(many / 4),
			'tags.html': '<a '.repeat(many),
			'ends.html': '</div></td>'.repeat(many),
			'lines.html': '<!-- <script '.repeat(many),
			'wide.html': `<table>${'<tr><td rowspan=9999 colspan=9999>x'.repeat(2000)}`,
			'a.enex': enex(`<content><![CDATA[${'<en-media '.repeat(many)}]]></content>`),
			'b.enex': enex('<resource '.repeat(many)),
			'c.enex': enex('<resource>'.repeat(many)),
			'd.enex': enex(`<content><![CDATA[${'<en-crypt>'.repeat(many)}]]></content>`),
			'e.enex': `<en-export>${'<note><title>x</title></note>'.repeat(5000)}`,
			'f.enex': `<!DOCTYPE en-export [<!ENTITY a "aaaa"><!ENTITY b "${'&a;'.repeat(1000)}">]>${enex('<content>&b;&b;</content>')}`
		};
		for (const [path, content] of Object.entries(files)) {
			const from = performance.now();
			await read(path, content).catch((err: unknown) =>
				expect(err, path).toBeInstanceOf(ImportError)
			);
			expect(performance.now() - from, path).toBeLessThan(8000);
		}
	}, 120_000);

	it('are refused when they are damaged or lead elsewhere', async () => {
		await expect(read('a.enex', 'no')).rejects.toThrow(/no export from Evernote/);
		await expect(read('a.jex', new Uint8Array(1024).fill(65))).rejects.toThrow(/damaged/);
		await expect(read('a.jex', tar({ '../../x.md': 'x' }))).rejects.toThrow(/lead outside/);
		await expect(read('a.zip', zip({ '../x.html': 'x' }))).rejects.toThrow(/lead outside/);
		await expect(
			read('a.zip', zip({ 'manifest.json': '{"format":"mila-export"}', 'workspace.json': '{' }))
		).rejects.toThrow(/damaged/);
		await expect(
			read('a.zip', zip({ 'manifest.json': '[]', 'workspace.json': '{"rows":{}}' }))
		).rejects.toBeInstanceOf(ImportError);
	});
});

it('sums are what they are elsewhere', () => {
	for (const n of [0, 1, 55, 56, 63, 64, 65, 1000]) {
		const b = Uint8Array.from({ length: n }, (_, i) => i * 7);
		expect(md5(b)).toBe(createHash('md5').update(b).digest('hex'));
	}
});

function tar(files: Files): Uint8Array {
	const parts: Buffer[] = [];
	for (const [name, content] of Object.entries(files)) {
		const data = Buffer.from(content as string);
		const head = Buffer.alloc(512);
		head.write(name, 0);
		head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
		head.write('0', 156);
		head.write('ustar', 257);
		parts.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
	}
	return new Uint8Array(Buffer.concat([...parts, Buffer.alloc(1024)]));
}
