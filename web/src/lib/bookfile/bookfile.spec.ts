// A book file made of a library's rows, and brought back out of it.
import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import type { JSONContent } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookSection } from '../book/types';
import { bookOfProject } from '../components/exchange/projectBook';
import { saveBook } from '../components/exchange/saveBook';
import { body, everything, fullBook, p, png, section } from '../export/testBook';
import { linkTarget } from '../links';
import { local } from '../sync/db';
import { createSeries, updateProject, updateSection } from '../sync/data';
import { engine } from '../sync/engine.svelte';
import { createPage } from '../sync/pages';
import { placeOf } from '../sync/spaces';
import { readFile, versionOf } from '../sync/book/pictures';
import { uuid } from '../uuid';
import { readAbout, readBook } from './format';
import { isBookFile, openBookFile, restoreBookFile } from './restore';
import { piecesSink } from './sink';
import { writeBookFile } from './writeBook';

const ws = 'w';
const other = 'elsewhere';
const replica = (at = ws) => engine.replica(at)!;

beforeEach(async () => {
	engine.sample(ws, []);
	engine.sample(other, []);
	await local.pictures.clear();
	vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
});
afterEach(() => {
	engine.dropSample(ws);
	engine.dropSample(other);
	vi.unstubAllGlobals();
});

async function add(name: string, sections: BookSection[], files: { name: string }[] = []) {
	const saved = await saveBook(
		ws,
		{
			title: name,
			author: '',
			sections,
			notices: [],
			files: files.map((f) => ({ ...f, mime: 'image/png', bytes: png(4, 4) }))
		},
		{ kind: 'new', fields: { name, type: 'novel', authorName: 'Wren Aldous' } }
	);
	return saved.projectId;
}
const write = (projectId: string) => writeBookFile(ws, { projectId }, { sink: piecesSink() });
async function restored(file: Blob, to = ws, files = false) {
	const open = await openBookFile(file);
	return restoreBookFile(to, open, { books: open.about.books.map((b) => b.id), files });
}
/** The made-up book has pictures that are nowhere; the ones that are somewhere have a test of their own. */
const withoutPictures = (s: BookSection): BookSection => {
	const bare = (n: JSONContent): JSONContent => ({
		...n,
		...(n.content && { content: n.content.filter((c) => c.type !== 'image').map(bare) })
	});
	return { ...s, body: bare(s.body), children: s.children.map(withoutPictures) };
};
const strip = (list: BookSection[]): unknown =>
	list.map((s) => ({ ...s, id: '', children: strip(s.children) }));
const unzip = async (file: Blob) => JSZip.loadAsync(await file.arrayBuffer());
/** The file with some of its parts changed, as somebody else might send it. */
async function changed(file: Blob, change: (zip: JSZip) => Promise<void> | void) {
	const zip = await unzip(file);
	await change(zip);
	return new Blob([(await zip.generateAsync({ type: 'uint8array' })) as Uint8Array<ArrayBuffer>]);
}

describe('a book file', () => {
	it('gives back the same book as a new project, text and marks alike', async () => {
		const { sections } = fullBook();
		sections.push(
			section('chapter', 'All of it', { body: everything() }),
			section('chapter', 'Left out', {
				included: false,
				children: [section('scene', 'Cut', { body: body(p('Still here.')) })]
			})
		);
		const id = await add('High Ground', sections.map(withoutPictures));
		const first = replica().sections(id)[0];
		await updateSection(ws, first.id, { synopsis: 'They reach\nthe harbor.' });
		await updateProject(ws, id, {
			subtitle: 'A novel',
			status: 'revising',
			color: 'teal',
			description: 'Two lines\nof it.',
			seriesId: await createSeries(ws, 'The Coast', 'Three books.'),
			seriesNumber: '2.5'
		});
		const { file, name, notices } = await write(id);
		expect(name).toBe('High Ground.preston.zip');
		expect(notices).toEqual([]);
		expect(await isBookFile(file)).toBe(true);

		const back = await restored(file, other);
		expect(back.notices).toEqual([]);
		const [made] = back.projectIds;
		expect(made).not.toBe(id);
		const now = replica(other).project(made)!;
		const { seriesId, sortKey } = now;
		expect(now).toEqual({ ...replica().project(id)!, id: made, seriesId, sortKey });
		expect(replica(other).series(now.seriesId)).toMatchObject({
			name: 'The Coast',
			description: 'Three books.'
		});
		// Every section, those left out of the book too, in the same order.
		const rows = (at: string, project: string) =>
			replica(at)
				.sections(project)
				.map((s) => [s.kind, s.role, s.title, s.synopsis, s.numbered, s.included]);
		expect(rows(other, made).length).toBeGreaterThan(8);
		expect(rows(other, made).sort()).toEqual(rows(ws, id).sort());
		const book = async (at: string, project: string) =>
			strip((await bookOfProject(at, project)).sections);
		expect(await book(other, made)).toEqual(await book(ws, id));
	});

	it('is one undo, and stands beside the book it was made of', async () => {
		const id = await add('High Ground', [section('chapter', 'One')]);
		const { file } = await write(id);
		await restored(file);
		expect(
			replica()
				.projects()
				.map((x) => x.name)
		).toEqual(['High Ground', 'High Ground (restored)']);
		await engine.undo();
		expect(
			replica()
				.projects()
				.map((x) => x.id)
		).toEqual([id]);
	});

	it('is read without Preston: Markdown, pictures as they were, links between files', async () => {
		const target = section('scene', 'The harbor', { body: body(p('Boats.')) });
		const id = await add(
			'High Ground',
			[
				section('chapter', 'The Tide', { children: [target] }),
				section('chapter', 'With a map', {
					body: {
						type: 'doc',
						content: [
							{
								type: 'paragraph',
								content: [{ type: 'image', attrs: { src: 'import:map.png', alt: 'Map' } }]
							}
						]
					}
				})
			],
			[{ name: 'map.png' }]
		);
		const harbor = replica()
			.sections(id)
			.find((s) => s.title === 'The harbor')!;
		const from = await add('Second', [
			section('chapter', 'Back', {
				body: {
					type: 'doc',
					content: [
						{
							type: 'paragraph',
							content: [
								{
									type: 'text',
									text: 'there',
									marks: [{ type: 'link', attrs: { href: `/projects/${id}?section=${harbor.id}` } }]
								}
							]
						}
					]
				}
			})
		]);
		const { file, name } = await writeBookFile(ws, { library: 'My books' }, { sink: piecesSink() });
		expect(name).toBe('My books.preston.zip');
		const zip = await unzip(file);
		expect(
			Object.keys(zip.files)
				.filter((x) => !x.includes('data/'))
				.sort()
		).toEqual([
			'High Ground/Manuscript/01 The Tide/00 The Tide.md',
			'High Ground/Manuscript/01 The Tide/01 The harbor.md',
			'High Ground/Manuscript/02 With a map.md',
			'High Ground/book.json',
			'High Ground/book.md',
			'High Ground/images/picture.png',
			'README.txt',
			'Second/Manuscript/01 Back.md',
			'Second/book.json',
			'Second/book.md',
			'preston.json'
		]);
		const text = (path: string) => zip.file(path)!.async('string');
		expect(await text('High Ground/Manuscript/02 With a map.md')).toContain(
			'![Map](../images/picture.png)'
		);
		expect(await zip.file('High Ground/images/picture.png')!.async('uint8array')).toEqual(
			png(4, 4)
		);
		expect(await text('Second/Manuscript/01 Back.md')).toContain(
			'[there](../../High%20Ground/Manuscript/01%20The%20Tide/01%20The%20harbor.md)'
		);

		// Restored, the link leads to the new section, and the picture is a new file.
		const back = await restored(file, other);
		const second = back.projectIds.find((x) => replica(other).project(x)!.name === 'Second')!;
		expect(from).not.toBe(second);
		const json = JSON.stringify((await bookOfProject(other, second)).sections);
		const href = /"href":"([^"]+)"/.exec(json)![1];
		const to = replica(other).section(linkTarget(href)!.id)!;
		expect(to.title).toBe('The harbor');
		expect(to.id).not.toBe(harbor.id);
		const first = back.projectIds.find((x) => x !== second)!;
		const src = /"src":"([^"]+)"/.exec(
			JSON.stringify((await bookOfProject(other, first)).sections)
		)![1];
		expect(versionOf(src)!.ws).toBe(other);
		expect(new Uint8Array(await (await readFile(src))!.arrayBuffer())).toEqual(png(4, 4));
		expect(await local.pictures.where('ws').equals(other).toArray()).toMatchObject([
			{ project: first, name: 'picture.png' }
		]);
	});

	it('keeps files in their folders, once each, and the library’s own', async () => {
		const id = await add('High Ground', [section('chapter', 'One')]);
		const put = async (project: string | null, folder: string | null, name: string) => {
			const file = uuid();
			const version = uuid();
			await engine.mutate(ws, 'file', file, {
				project_id: project,
				folder_id: folder,
				name,
				uploaded_by: '',
				deleted_at: null
			});
			await engine.mutate(ws, 'file_version', version, {
				file_id: file,
				number: 1,
				mime: 'application/pdf',
				size: 5,
				deleted_at: null
			});
			return `/api/v1/libraries/${ws}/file-versions/${version}/file`;
		};
		const folder = uuid();
		await engine.mutate(ws, 'folder', folder, { project_id: id, parent_id: null, name: 'Maps?' });
		const served = new Map([
			[await put(id, folder, 'con.pdf'), 'one'],
			[await put(null, null, 'Shared.pdf'), 'two']
		]);
		await put(id, null, 'Gone.pdf');
		vi.stubGlobal('fetch', async (src: string) =>
			served.has(src) ? new Response(served.get(src)) : new Response(null, { status: 404 })
		);
		const { file, notices } = await writeBookFile(ws, { library: 'Mine' }, { sink: piecesSink() });
		expect(notices).toMatchObject([
			{ kind: 'missing', where: 'High Ground: Gone.pdf', message: 'This file could not be read.' }
		]);
		const zip = await unzip(file);
		expect(await zip.file('High Ground/Files/Maps/con_.pdf')!.async('string')).toBe('one');
		expect(await zip.file('Files/Shared.pdf')!.async('string')).toBe('two');
		const about = readAbout(await zip.file('preston.json')!.async('string'));
		expect(about.missing).toEqual([
			{ where: 'High Ground: Gone.pdf', why: 'This file could not be read.' }
		]);

		const back = await restored(file, other, true);
		const [mine] = replica(other).folders(null, null);
		expect(mine.name).toBe('Mine');
		const [maps] = replica(other).folders(back.projectIds[0], null);
		expect(maps.name).toBe('Maps?');
		const waiting = await local.pictures.where('ws').equals(other).toArray();
		expect(waiting.map((w) => [w.name, w.project, w.folder]).sort()).toEqual([
			['Shared.pdf', '', mine.id],
			['con.pdf', back.projectIds[0], maps.id]
		]);
		await back.undo();
		expect(replica(other).projects()).toEqual([]);
		expect(replica(other).folders(null, null)).toEqual([]);
	});

	it('says when a bible or notes are left out, of the project or of its series', async () => {
		const id = await add('High Ground', fullBook().sections.map(withoutPictures));
		const said = async () => (await write(id)).notices.map((n) => n.message);
		expect(await said()).toEqual([]);
		await createPage(ws, placeOf({ kind: 'project', id }, 'notes'), { title: 'To look up' });
		expect(await said()).toEqual(['Its project compendium and notes are not in the file.']);

		const second = await add('Low Water', []);
		const seriesId = await createSeries(ws, 'The Coast', '');
		await updateProject(ws, second, { seriesId });
		await createPage(ws, placeOf({ kind: 'series', id: seriesId }, 'bible'), { title: 'Tides' });
		expect((await write(second)).notices.map((n) => n.where)).toEqual(['Low Water']);
		const { notices } = await writeBookFile(ws, { library: 'Mine' }, { sink: piecesSink() });
		expect(notices.map((n) => n.where).sort()).toEqual(['High Ground', 'Low Water', 'The Coast']);
	});

	it('reads the Markdown of a section somebody has edited, and only then', async () => {
		const id = await add('High Ground', [
			withoutPictures(section('scene', 'Same', { body: everything() })),
			section('scene', 'Edited', { body: body(p('Before.')) })
		]);
		const { file } = await write(id);
		const mine = await changed(file, async (zip) => {
			const same = 'High Ground/Manuscript/01 Same.md';
			// An editor that changes line ends has not edited the text.
			zip.file(same, (await zip.file(same)!.async('string')).replace(/\n/g, '\r\n'));
			const path = 'High Ground/Manuscript/02 Edited.md';
			const text = await zip.file(path)!.async('string');
			zip.file(
				path,
				text
					.replace('"Edited"', '"New name"')
					.replace('Before.', '**After** <b onclick="x()">it</b>, [bad](javascript:alert(1)).')
			);
		});
		const back = await restored(mine);
		expect(back.notices.map((n) => [n.where, n.message])).toEqual([
			['High Ground: Edited', 'It was edited outside Preston, so its Markdown was read.'],
			['High Ground: Edited', 'HTML tags were taken out and their words kept.']
		]);
		const [same, edited] = (await bookOfProject(ws, back.projectIds[0])).sections;
		const [was] = (await bookOfProject(ws, id)).sections;
		expect(same.body).toEqual(was.body);
		expect(edited.title).toBe('New name');
		const json = JSON.stringify(edited.body);
		expect(json).toContain('After');
		expect(json).not.toMatch(/javascript|onclick/);
	});
});

describe('a book file from a stranger', () => {
	const evil = async (
		doc: unknown,
		more: (book: ReturnType<typeof readBook>) => void = () => {}
	) => {
		const id = await add('High Ground', [section('scene', 'One', { body: body(p('Words.')) })]);
		const { file } = await write(id);
		return changed(file, async (zip) => {
			const path = Object.keys(zip.files).find((x) => /data\/text\/.*json/.test(x))!;
			zip.file(path, typeof doc === 'string' ? doc : JSON.stringify(doc));
			const book = JSON.parse(await zip.file('High Ground/book.json')!.async('string'));
			more(book);
			zip.file('High Ground/book.json', JSON.stringify(book));
		});
	};
	const textIn = async (file: Blob) => {
		const back = await restored(file, other);
		return JSON.stringify((await bookOfProject(other, back.projectIds[0])).sections[0].body);
	};
	const para = (...content: JSONContent[]) => ({
		type: 'doc',
		content: [{ type: 'paragraph', content }]
	});

	it('keeps no address that runs or loads, and no node it does not know', async () => {
		const link = (href: string) => ({
			type: 'text',
			text: 'x',
			marks: [
				{ type: 'link', attrs: { href } },
				{ type: 'evil', attrs: {} }
			]
		});
		const json = await textIn(
			await evil(
				para(
					link('javascript:alert(1)'),
					link('/projects/a?section=b'),
					link('https://example.com/'),
					{ type: 'image', attrs: { src: 'https://track.example/x.png', alt: 'Track' } },
					{ type: 'constructor', content: [{ type: 'text', text: 'kept' }] }
				)
			)
		);
		expect(json).not.toMatch(/javascript|track\.example|evil|constructor|section=b/);
		expect(json).toContain('https://example.com/');
		expect(json).toContain('[Track]');
		expect(json).toContain('kept');
	});

	it.each([
		['not JSON', '{'],
		['no document', '[]'],
		['a shape the editor refuses', { type: 'doc', content: [{ type: 'table', content: [] }] }],
		['nested without end', `${'{"type":"doc","content":['.repeat(3000)}${']}'.repeat(3000)}`]
	])('falls back on the Markdown for %s', async (_, doc) => {
		expect(await textIn(await evil(doc))).toContain('Words.');
	});

	it('puts sections only where they may be, whatever it says', async () => {
		const file = await evil(para({ type: 'text', text: 'x' }), (book) => {
			const [one] = book.sections;
			book.sections = [
				{ ...one, id: 'a', parent: 'a', kind: 'scene' },
				{ ...one, id: 'b', parent: 'a', kind: 'chapter' },
				{ ...one, id: 'c', parent: 'nowhere', kind: 'nonsense' as never },
				{ ...one, id: 'a', parent: null }
			];
			Object.assign(book.project, { type: 7, language: 'not a language', color: 'url(x)' });
			book.pictures = { '/x': '../../etc/passwd' };
		});
		const { projectIds } = await restored(file, other);
		expect(replica(other).project(projectIds[0])).toMatchObject({ type: 'other', language: '' });
		expect(
			replica(other)
				.sections(projectIds[0])
				.map((s) => [s.kind, s.parentId])
		).toEqual([
			['scene', null],
			['chapter', null],
			['scene', null]
		]);
	});

	it('writes nothing when a book in it is damaged', async () => {
		const id = await add('High Ground', [section('scene', 'One')]);
		await add('Second', [section('scene', 'Two')]);
		const { file } = await writeBookFile(ws, { library: 'Mine' }, { sink: piecesSink() });
		expect(id).toBeTruthy();
		const bad = await changed(file, (zip) => void zip.file('Second/book.json', '{'));
		await expect(restored(bad, other)).rejects.toThrow('damaged');
		expect(replica(other).projects()).toEqual([]);
		expect(await local.pictures.count()).toBe(0);
	});

	it('is refused from a newer version, and when it is something else', async () => {
		const about = { format: 'preston-book', version: 2, books: [] };
		expect(() => readAbout(JSON.stringify(about))).toThrow('newer version');
		expect(() => readAbout('{"format":"other"}')).toThrow('not a Preston book file');
		expect(await isBookFile(new Blob(['x']))).toBe(false);
	});

	it('is found inside the folder an unpacked one was packed again with', async () => {
		const id = await add('High Ground', [section('scene', 'One', { body: body(p('Words.')) })]);
		const zip = await unzip((await write(id)).file);
		const again = new JSZip();
		for (const [path, part] of Object.entries(zip.files))
			again.file(`Packed/${path}`, await part.async('uint8array'));
		again.file('__MACOSX/Packed/._preston.json', 'x');
		const file = new Blob([
			(await again.generateAsync({ type: 'uint8array' })) as Uint8Array<ArrayBuffer>
		]);
		expect(await textIn(file)).toContain('Words.');
	});
});
