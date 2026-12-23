// The Markdown folder as the page keeps it, over a library's real rows and a
// stand-in for the desktop app.
import 'fake-indexeddb/auto';
import type { JSONContent } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rowsOfText } from '../components/exchange/sectionDocs';
import { listFolder } from '../desktop';
import { versionUrl } from '../files';
import { body, image, link, p, png, t } from '../export/testBook';
import { forgetRegistered } from '../forgetting';
import { readManuscript } from '../import/markdown';
import { local } from '../sync/db';
import {
	createProject,
	createSection,
	deleteSection,
	moveSection,
	renameProject,
	updateSection
} from '../sync/data';
import { engine } from '../sync/engine.svelte';
import { keepPictures } from '../sync/book/pictures';
import type { SectionKind } from '../book/types';
import { toasts } from '../toasts.svelte';
import { uuid } from '../uuid';
import { folders, keepFolders, lookRound, turnFolder, TIMES } from './folders.svelte';
import { folderApp, forgetMade } from './made.svelte';
import { TestApp } from './testApp';
import { writeProject } from './writeFolder';

const ws = 'w';
const replica = () => engine.replica(ws)!;
let app: TestApp;

const stored = new Map<string, string>();
beforeEach(async () => {
	stored.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => stored.get(k) ?? null,
		setItem: (k: string, v: string) => void stored.set(k, v),
		removeItem: (k: string) => void stored.delete(k)
	});
	engine.sample(ws, []);
	await local.pictures.clear();
	app = new TestApp();
	vi.stubGlobal('window', {
		__TAURI_INTERNALS__: app.internals,
		addEventListener: () => {},
		removeEventListener: () => {}
	});
	vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
	toasts.items = [];
});
afterEach(() => {
	forgetRegistered();
	engine.dropSample(ws);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const project = (name = 'High Ground') =>
	createProject(ws, { name, type: 'novel' }, { empty: true });
/** A project that somebody else made. */
async function theirs(name: string) {
	const id = await project(name);
	forgetMade(id);
	return id;
}
const add = (id: string, kind: SectionKind, title: string, parentId: string | null = null) =>
	createSection(ws, id, { kind, parentId, title });
/** Adds to a section's text, as typing does. */
async function type(id: string, doc: JSONContent) {
	for (const data of rowsOfText(doc))
		await engine.mutate(ws, 'section_update', uuid(), { section_id: id, data, deleted_at: null });
}
async function write(id: string, to = app) {
	to.of(id).on = true;
	vi.stubGlobal('window', { ...window, __TAURI_INTERNALS__: to.internals });
	const result = await writeProject(ws, replica(), replica().project(id)!, await listFolder(id));
	vi.stubGlobal('window', { ...window, __TAURI_INTERNALS__: app.internals });
	return result;
}
const files = (id: string, of = app) => Object.fromEntries([...of.of(id).files].sort());
const putSince = (n: number) =>
	app.log.slice(n).flatMap(({ request }) => request.put.map((f) => f.path.join('/')));
const sectionLink = (project: string, id: string) => link(`/projects/${project}?section=${id}`);

describe('a project’s files', () => {
	it('are laid out as the book is, scenes left out of it too', async () => {
		const id = await project();
		const tide = await add(id, 'chapter', 'The Tide');
		const harbor = await add(id, 'scene', 'The harbor: at night', tide);
		await type(harbor, body(p('The boats were ', t('out', 'bold'), '.')));
		const cut = await add(id, 'scene', 'Cut', tide);
		await updateSection(ws, cut, { included: false });
		expect(await write(id)).toMatchObject({ stopped: null, kept: [], again: false });
		const all = files(id);
		expect(Object.keys(all)).toEqual([
			'Manuscript/01 The Tide/00 The Tide.md',
			'Manuscript/01 The Tide/01 The harbor - at night.md',
			'Manuscript/01 The Tide/02 Cut.md',
			'book.md'
		]);
		expect(all['Manuscript/01 The Tide/01 The harbor - at night.md']).toContain(
			'The boats were **out**.'
		);
		expect(all['Manuscript/01 The Tide/02 Cut.md']).toContain('included: false');
		expect(all['book.md']).toContain('title: "High Ground"');
	});

	it('are written again only when something in them changed', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		const two = await add(id, 'scene', 'Two');
		const three = await add(id, 'scene', 'Three');
		await type(one, body(p(t('the second', sectionLink(id, two)))));
		await write(id);
		expect(files(id)['Manuscript/01 One.md']).toContain('[the second](02%20Two.md)');
		let n = app.log.length;
		await write(id);
		expect(app.log.length).toBe(n);

		await type(three, body(p('New.')));
		await write(id);
		expect(putSince(n)).toEqual(['Manuscript/03 Three.md']);

		// Another name for the second: its own file, and the one with a link to it.
		n = app.log.length;
		await updateSection(ws, two, { title: 'The boat' });
		await write(id);
		expect(putSince(n).sort()).toEqual([
			'Manuscript/01 One.md',
			'Manuscript/02 The boat.md',
			'book.md'
		]);
		expect(files(id)['Manuscript/01 One.md']).toContain('[the second](02%20The%20boat.md)');
		expect(files(id)).not.toHaveProperty(['Manuscript/02 Two.md']);
	});

	it('take in an edit made earlier on another device that comes later', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await type(one, body(p('Here.')));
		await write(id);
		const [data] = rowsOfText(body(p('From the train.')));
		const row = uuid();
		const at = '1700000000000-0000-train';
		replica().apply({
			entity: 'section_update',
			id: row,
			values: { section_id: one, data, deleted_at: null },
			clocks: { section_id: at, data: at, deleted_at: at }
		});
		await write(id);
		expect(files(id)['Manuscript/01 One.md']).toContain('From the train.');
	});

	it('match the book after a day of edits', async () => {
		let seed = 7;
		const random = (n: number) => {
			seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
			return (seed >> 8) % n;
		};
		const TITLES = [
			'The harbor',
			'the harbor',
			'Con',
			'A/B: what?',
			'',
			'...',
			'Ebb',
			'é'.repeat(90)
		];
		const id = await project();
		const some = () => {
			const all = replica().sections(id);
			return all[random(all.length)];
		};
		for (let i = 0; i < 6; i++) await add(id, 'chapter', TITLES[i]);
		let writes = 0;
		for (let i = 0; i < 400; i++) {
			const all = replica().sections(id);
			const s = some();
			const what = random(12);
			const title = TITLES[random(TITLES.length)];
			if (what < 2 || all.length < 5) {
				const chapters = all.filter((x) => x.kind === 'chapter' && !x.parentId);
				const into = chapters[random(chapters.length + 1)];
				await add(id, into ? 'scene' : 'chapter', title, into?.id ?? null);
			} else if (what < 6) await type(s.id, body(p(`Line ${i}.`)));
			else if (what === 6) await type(s.id, body(p(t('see', sectionLink(id, some().id)))));
			else if (what === 7) await updateSection(ws, s.id, { title });
			else if (what === 8) await updateSection(ws, s.id, { included: !s.included });
			else if (what === 9) {
				if (s.kind === 'scene' || i % 5 === 0) await deleteSection(ws, s.id);
			} else if (what === 10) {
				const beside = all.filter((x) => x.parentId === s.parentId && x.id !== s.id);
				const first = beside[0];
				if (first)
					await moveSection(ws, s.id, { parentId: s.parentId, before: null, after: first.sortKey });
			} else await renameProject(ws, id, `High Ground ${i}`);
			if (random(4) === 0) {
				expect((await write(id)).kept).toEqual([]);
				writes++;
				// As a folder made now would be, and not only at the end.
				if (writes % 10) continue;
				const afresh = new TestApp();
				await write(id, afresh);
				expect(files(id)).toEqual(files(id, afresh));
			}
		}
		expect(writes).toBeGreaterThan(80);
		expect(replica().sections(id).length).toBeGreaterThan(12);
		expect(Object.values(files(id)).join().split('](').length).toBeGreaterThan(3);
	});

	it('come back as the book they were when the folder is imported', async () => {
		const id = await project();
		const tide = await add(id, 'chapter', 'The Tide');
		const harbor = await add(id, 'scene', 'The harbor', tide);
		await type(harbor, body(p('The boats were out.')));
		await write(id);
		// With the seal the app puts in, and what it says of itself.
		const folder = Object.entries({
			...files(id),
			'README.txt': '---\nPreston writes these files.'
		}).map(([path, text]) => {
			const bytes = new TextEncoder().encode(text.replace('---\n', '---\npreston: "1 2 3"\n'));
			return { path: `High Ground/${path}`, size: bytes.length, read: async () => bytes };
		});
		const read = await readManuscript(folder);
		expect(read.title).toBe('High Ground');
		expect(read.sections).toMatchObject([
			{ kind: 'chapter', title: 'The Tide', children: [{ kind: 'scene', title: 'The harbor' }] }
		]);
		expect(JSON.stringify(read.sections)).toContain('The boats were out.');
		expect(JSON.stringify(read)).not.toContain('Preston writes');
	});
});

describe('pictures', () => {
	it('are named by what they are, sent once, and go with the last scene that shows them', async () => {
		const id = await project();
		const [kept] = await keepPictures(ws, id, [
			{ name: 'Map: north.png', mime: 'image/png', bytes: png(8, 8) }
		]);
		const src = (kept as { src: string }).src;
		const one = await add(id, 'scene', 'One');
		const two = await add(id, 'scene', 'Two');
		for (const s of [one, two]) await type(s, body(image(src, { alt: 'Map' })));
		expect((await write(id)).again).toBe(false);
		const name = Object.keys(files(id)).find((f) => f.startsWith('images/'))!;
		expect(name).toMatch(/^images\/Map - north-[0-9a-f]{8}\.png$/);
		expect(files(id)['Manuscript/02 Two.md']).toContain(
			`![Map](../${name.replaceAll(' ', '%20')})`
		);
		expect(putSince(0).filter((f) => f === name)).toHaveLength(1);
		await deleteSection(ws, one);
		await write(id);
		expect(files(id)).toHaveProperty([name]);
		await deleteSection(ws, two);
		await write(id);
		expect(Object.keys(files(id))).toEqual(['book.md']);
	});

	it('that are not here yet are asked for again, and an address elsewhere is not read', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		const src = versionUrl(ws, uuid());
		const fetched = vi.fn(async () => new Response(null, { status: 404 }));
		vi.stubGlobal('fetch', fetched);
		await type(
			one,
			body(image(src), image('https://elsewhere.example/x.png'), image(versionUrl('other', uuid())))
		);
		expect((await write(id)).again).toBe(true);
		expect(fetched.mock.calls).toEqual([[src]]);
		fetched.mockImplementation(async () => new Response(png(4, 4) as BodyInit));
		expect((await write(id)).again).toBe(false);
		expect(Object.keys(files(id)).filter((f) => f.startsWith('images/'))).toHaveLength(1);
	});
});

it('writes the rest when the app refuses one file', async () => {
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	const id = await project();
	for (const title of ['One', 'Two', 'Three', 'Four', 'Five']) await add(id, 'scene', title);
	app.refuse = (f) => f.path.at(-1) === '03 Three.md';
	const result = await write(id);
	expect(Object.keys(files(id))).toHaveLength(5);
	expect(result.refused).toEqual([
		{ path: 'Manuscript/03 Three.md', why: 'that name can’t be used.' }
	]);
	// It is not for the moment, so it is not tried again until something changes.
	expect(result.again).toBe(false);
});

describe('when the person’s access ends halfway', () => {
	/** A project with its files, one of them to be written again. */
	const begun = async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await add(id, 'scene', 'Two');
		await type(one, body(p('The boats were out.')));
		await write(id);
		await updateSection(ws, one, { synopsis: 'Boats.' });
		const before = files(id);
		const had = await listFolder(id);
		return { id, before, run: () => writeProject(ws, replica(), replica().project(id)!, had) };
	};

	it('leaves the files as they are when the library’s copy is replaced', async () => {
		const { id, before, run } = await begun();
		const done = run();
		replica().replaceAll([]);
		expect(await done).toMatchObject({ again: true, kept: [] });
		expect(files(id)).toEqual(before);
	});

	it('leaves them when the library itself is taken off this device', async () => {
		const { id, before, run } = await begun();
		const done = run();
		engine.dropSample(ws);
		expect(await done).toMatchObject({ again: true });
		expect(files(id)).toEqual(before);
	});
});

it('asks again with a new key when the app has a new one', async () => {
	const id = await project();
	await listFolder(id);
	Object.assign(window, { __PRESTON_PAGE_KEY__: 'an-old-one' });
	expect((await listFolder(id)).local).toBe(true);
	expect(app.calls).toEqual([
		'desktop_page_key',
		'desktop_folder_list',
		'desktop_folder_list',
		'desktop_page_key',
		'desktop_folder_list'
	]);
});

describe('keeping them up to date', () => {
	let time = 0;
	const round = async (after = 0) => {
		time += after;
		await lookRound(() => time);
	};
	beforeEach(() => {
		time = Date.now();
		vi.spyOn(Date, 'now').mockImplementation(() => time);
	});

	it('is on by itself in a place on this computer, and waits until typing stops', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await round();
		expect(Object.keys(files(id))).toEqual(['Manuscript/01 One.md', 'book.md']);
		expect(folders.get(id)).toMatchObject({ on: true, stopped: null, written: time });
		await type(one, body(p('A first line.')));
		await round(2000);
		await round(2000);
		expect(files(id)['Manuscript/01 One.md']).not.toContain('A first line.');
		await round(2000);
		expect(files(id)['Manuscript/01 One.md']).toContain('A first line.');
		// Typing that never stops is written all the same.
		const n = app.log.length;
		for (let i = 0; i < 17; i++) {
			await type(one, body(p(`Line ${i}.`)));
			await round(2000);
		}
		expect(app.log.length).toBe(n + 1);
	});

	it('is off on a server but for projects made here, and the person is asked once', async () => {
		app.local = false;
		app.allowed = null;
		const shared = await theirs('Shared');
		await round();
		expect(app.asked).toBe(0);
		expect(files(shared)).toEqual({});
		const [mine, second] = [await project('Mine'), await project('Second')];
		await round();
		expect(app.asked).toBe(1);
		expect(Object.keys(files(mine))).toEqual(['book.md']);
		expect(Object.keys(files(second))).toEqual(['book.md']);
		// Another's project that comes later is not copied, though the server may.
		const later = await theirs('Later');
		await round();
		expect(files(later)).toEqual({});
		expect(files(shared)).toEqual({});
		await turnFolder(shared, true);
		await round();
		expect(Object.keys(files(shared))).toEqual(['book.md']);
	});

	it('writes nothing for a server the person said no to', async () => {
		app.local = false;
		app.allowed = null;
		app.answer = false;
		const id = await project();
		await round();
		await round(TIMES.again);
		expect(app.asked).toBe(1);
		expect(app.log).toEqual([]);
		expect(folders.get(id)).toMatchObject({ on: false, allowed: false });
	});

	it('stops when the folder was deleted, says so once, and starts again when asked', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await round();
		app.of(id).files.clear();
		await type(one, body(p('More.')));
		await round();
		await round(5000);
		expect(folders.get(id)!.stopped).toBe('deleted');
		await type(one, body(p('And more.')));
		await round();
		await round(TIMES.again);
		expect(files(id)).toEqual({});
		expect(toasts.items.map((x) => x.message)).toEqual([
			'The Markdown folder of High Ground was deleted, so Preston no longer writes it.'
		]);
		toasts.items[0].action!.run();
		await vi.waitFor(() => expect(folders.get(id)!.stopped).toBeNull());
		await round();
		expect(files(id)['Manuscript/01 One.md']).toContain('And more.');
	});

	it('says that a file changed outside was kept', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await round();
		app.of(id).files.set('Manuscript/01 One.md', 'mine');
		await type(one, body(p('More.')));
		await round();
		await round(5000);
		expect(toasts.items[0].message).toContain('01 One (changed outside Preston, 2026-12-22).md');
		expect(Object.values(files(id))).toContain('mine');
	});

	it('says that an earlier copy was there', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await round();
		const write = app.write.bind(app);
		app.write = (to, request) => ({
			...write(to, request),
			kept: ['01 One (earlier copy, 2026-12-22 2).md']
		});
		await type(one, body(p('More.')));
		await round();
		await round(5000);
		expect(toasts.items[0].message).toBe(
			'The Markdown folder of High Ground had an earlier copy of a file. It is kept as “01 One (earlier copy, 2026-12-22 2).md”.'
		);
	});

	it('goes on with the others when one project’s can’t be done', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const [bad, good] = [await project('Bad'), await project('Good')];
		const set = app.set.bind(app);
		app.set = (id, on) => {
			if (id === bad) throw new Error('There are too many projects in the Markdown folder.');
			return set(id, on);
		};
		await round();
		expect(Object.keys(files(good))).toEqual(['book.md']);
		expect(app.of(bad).on).toBeNull();
		app.set = set;
		await round(5000);
		expect(files(bad)).toEqual({});
		await round(TIMES.again);
		expect(Object.keys(files(bad))).toEqual(['book.md']);
	});

	it('tries again after a while when Documents could not be reached', async () => {
		const id = await project();
		app.reachable = false;
		await round();
		expect(files(id)).toEqual({});
		await round(TIMES.again);
		expect(toasts.items.map((x) => x.message)).toEqual([
			'The Markdown folder of High Ground is not up to date: your Documents folder can’t be reached.'
		]);
		app.reachable = true;
		await round(5000);
		expect(files(id)).toEqual({});
		await round(TIMES.again);
		expect(Object.keys(files(id))).toEqual(['book.md']);
		expect(folders.get(id)!.stopped).toBeNull();
	});
});

describe('trouble with the folder', () => {
	let time = 0;
	const round = async (after = 0) => {
		time += after;
		await lookRound(() => time);
	};
	const said = () => toasts.items.map((x) => x.message);
	beforeEach(() => {
		time = Date.now();
		vi.spyOn(Date, 'now').mockImplementation(() => time);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	it('takes nothing written since the backup that a server was put back from', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await type(one, body(p('Last week.')));
		const gone = await add(id, 'scene', 'Gone');
		await round();
		const backup = JSON.parse(JSON.stringify([...replica().rows.values()]));
		time += 86_400_000;
		await type(one, body(p('THIS WEEK.')));
		const kept = await keepPictures(ws, id, [
			{ name: 'Map.png', mime: 'image/png', bytes: png(8, 8) },
			{ name: 'Boat.png', mime: 'image/png', bytes: png(9, 9) }
		]);
		const [map, boat] = kept.map((k) => image((k as { src: string }).src));
		const two = await add(id, 'scene', 'Two');
		await type(two, body(p('A NEW SCENE.'), map));
		await type(one, body(boat));
		// Moved since, and moved back by the backup.
		await deleteSection(ws, gone);
		await round();
		await round(5000);
		const pictures = Object.keys(files(id)).filter((f) => f.startsWith('images/'));
		expect(pictures).toHaveLength(2);
		expect(files(id)).not.toHaveProperty(['Manuscript/02 Gone.md']);

		replica().replaceAll(backup);
		for (const wait of [2000, 5000, TIMES.again, TIMES.again]) await round(wait);
		const now = files(id);
		expect(now['Manuscript/01 One.md']).not.toContain('THIS WEEK.');
		expect(now['Manuscript/01 One (newer copy, 2026-12-22).md']).toContain('THIS WEEK.');
		expect(now['Manuscript/02 Gone.md']).toBeTruthy();
		expect(Object.values(now).join()).toContain('A NEW SCENE.');
		// With the pictures in it.
		expect(Object.keys(now)).toEqual(expect.arrayContaining(pictures));
		expect(said()).toEqual([
			'The Markdown folder of High Ground had a newer copy of a file than Preston has. It is kept as “01 One (newer copy, 2026-12-22).md”.'
		]);
	});

	it('keeps them also when the old text was edited before the app saw it', async () => {
		const id = await project();
		replica().epoch = 'one';
		const one = await add(id, 'scene', 'One');
		const two = await add(id, 'scene', 'Two');
		await type(two, body(p('As it was.')));
		await round();
		const backup = JSON.parse(JSON.stringify([...replica().rows.values()]));
		time += 86_400_000;
		await type(one, body(p('THIS WEEK.')));
		await round();
		await round(5000);
		// Both at once, as in engine.svelte.ts; and then somebody writes in it.
		replica().epoch = 'two';
		replica().replaceAll(backup);
		time += 86_400_000;
		await type(one, body(p('Edited since.')));
		await round(2000);
		await round(5000);
		const now = files(id);
		expect(now['Manuscript/01 One.md']).toContain('Edited since.');
		expect(now['Manuscript/01 One (earlier copy, 2026-12-22).md']).toContain('THIS WEEK.');
		// The rest was gone over, and is as it was.
		expect(Object.keys(now)).toHaveLength(4);
		const n = app.log.length;
		await write(id);
		expect(app.log.length).toBe(n);
	});

	it('names the project’s new name and its file in the same request', async () => {
		const id = await project();
		await add(id, 'scene', 'One');
		await write(id);
		const n = app.log.length;
		time += 60_000;
		// More than one request holds, and all of it is new.
		for (let i = 0; i < 150; i++) await add(id, 'scene', `Scene ${i}`);
		await renameProject(ws, id, 'Low Ground');
		await write(id);
		// By this the app knows that another computer has renamed the folder already.
		expect(app.log[n].request.name).toBe('Low Ground');
		expect(app.log[n].request.put[0].path).toEqual(['book.md']);
		expect(app.log[n].request.put[0].text).toContain('Low Ground');
	});

	it('leaves another computer’s later files until this one has had all there is', async () => {
		const id = await project();
		await add(id, 'scene', 'One');
		await round();
		const write = app.write.bind(app);
		const asked: (boolean | undefined)[] = [];
		app.write = (to, request) => {
			asked.push(request.current);
			if (request.current) return write(to, request);
			return { stopped: null, written: [], newer: ['Manuscript/01 One.md'], kept: [], failed: [] };
		};
		await updateSection(ws, replica().sections(id)[0].id, { title: 'One' });
		await type(replica().sections(id)[0].id, body(p('More.')));
		await round(2000);
		await round(5000);
		expect(folders.get(id)).toMatchObject({ newer: true, stopped: null });
		for (let i = 0; i < 9; i++) await round(TIMES.again);
		expect(asked.length).toBeGreaterThan(8);
		expect(asked).not.toContain(true);
		await round(TIMES.again);
		expect(asked).toContain(true);
		expect(folders.get(id)).toMatchObject({ newer: false });
		expect(files(id)['Manuscript/01 One.md']).toContain('More.');
	});

	it('says so when no file can be written, and which', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await round();
		const write = app.write.bind(app);
		app.write = (_, request) => ({
			stopped: 'failed',
			written: [],
			newer: [],
			kept: [],
			failed: request.put.map((f) => f.path.join('/'))
		});
		await type(one, body(p('More.')));
		await round(2000);
		await round(5000);
		const written = folders.get(id)!.written;
		expect(folders.get(id)).toMatchObject({
			stopped: 'failed',
			left: [{ path: 'Manuscript/01 One.md' }]
		});
		// A program may only have had it open for a moment.
		expect(said()).toEqual([]);
		for (let i = 0; i < 60; i++) await round(TIMES.again);
		expect(said()).toEqual([
			'The Markdown folder of High Ground is not up to date: nothing can be written there.'
		]);
		expect(folders.get(id)!.written).toBe(written);
		app.write = write;
		await round(TIMES.again);
		expect(folders.get(id)).toMatchObject({ stopped: null, left: [], written: time });
		expect(files(id)['Manuscript/01 One.md']).toContain('More.');
	});

	it('names the one file that stays unwritten, and keeps the one it had', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await add(id, 'scene', 'Two');
		await round();
		const write = app.write.bind(app);
		app.write = (to, request) => {
			const open = (f: { path: string[] }) => f.path.at(-1) === '01 First.md';
			const done = write(to, { ...request, put: request.put.filter((f) => !open(f)) });
			return { ...done, failed: request.put.filter(open).map((f) => f.path.join('/')) };
		};
		await updateSection(ws, one, { title: 'First' });
		await round(2000);
		await round(5000);
		await round(TIMES.again);
		expect(said()).toEqual([
			'The Markdown folder of High Ground is not up to date. “01 First.md” could not be written. Preston will try again.'
		]);
		expect(files(id)).toHaveProperty(['Manuscript/01 One.md']);
		app.write = write;
		await round(TIMES.again);
		expect(Object.keys(files(id))).toEqual([
			'Manuscript/01 First.md',
			'Manuscript/02 Two.md',
			'book.md'
		]);
	});

	it('says when the app refuses a file, once', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		app.refuse = (f) => f.path.at(-1) === '01 One.md';
		await round();
		await type(one, body(p('More.')));
		await round(5000);
		await round(5000);
		expect(said()).toEqual([
			'The Markdown folder of High Ground is not up to date. “01 One.md” can’t be written: that name can’t be used.'
		]);
		expect(folders.get(id)!.left).toHaveLength(1);
	});

	it('asks a busy app again', async () => {
		const id = await project();
		const one = await add(id, 'scene', 'One');
		await round();
		const write = app.write.bind(app);
		app.write = () => {
			throw 'The app is busy with the Markdown folder. Try again.';
		};
		await type(one, body(p('More.')));
		await round(2000);
		await round(5000);
		expect(folders.get(id)!.left).toEqual([{ path: 'Manuscript/01 One.md' }]);
		app.write = write;
		await round(TIMES.again);
		expect(files(id)['Manuscript/01 One.md']).toContain('More.');
		expect(folders.get(id)!.left).toEqual([]);
	});

	it('turns nothing on while the app can’t read its list', async () => {
		const id = await project();
		await round();
		await turnFolder(id, false);
		forgetRegistered();
		app.unread = true;
		await round();
		for (let i = 0; i < 5; i++) await round(TIMES.again);
		expect(app.of(id).on).toBe(false);
		expect(said()).toEqual([
			'The Markdown folder of High Ground is not up to date: Preston can’t read its list of the files.'
		]);
		app.unread = false;
		await round(TIMES.again);
		expect(folders.get(id)).toMatchObject({ on: false, stopped: null });
	});

	it('leaves a word where a picture can’t be copied', async () => {
		const id = await project();
		// From an imported book, and waiting to be sent; and one the server has.
		const src = versionUrl(ws, 'waits');
		const bytes = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>']);
		await local.pictures.put({
			id: 'waits',
			ws,
			file: uuid(),
			project: id,
			name: 'Map.svg',
			mime: 'image/svg+xml',
			bytes
		});
		vi.stubGlobal('fetch', async () => new Response(bytes));
		const one = await add(id, 'scene', 'One');
		await type(
			one,
			body(image(src, { alt: 'The coast' }), image(versionUrl(ws, uuid())), p('After.'))
		);
		expect((await write(id)).again).toBe(false);
		const text = files(id)['Manuscript/01 One.md'];
		expect(text).toContain('Picture not copied: Map.svg. The coast');
		expect(text).toContain('Picture not copied: picture');
	});
});

describe('the desktop app a page finds itself in', () => {
	const offered = async (id: string) => {
		const { projectMenu } = await import('../menus');
		const items = projectMenu(ws, id)!.items;
		return items.some((x) => x !== 'separator' && x.id === 'folder');
	};
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
	});
	afterEach(() => void vi.useRealTimers());

	it.each([
		'Command desktop_page_key not allowed by ACL',
		'Command desktop_page_key not found',
		'desktop_page_key not allowed. Command not found'
	])('is asked once and left alone when it is too old (%s)', async (says) => {
		const warned = vi.spyOn(console, 'warn');
		app.internals.invoke = vi.fn(async () => Promise.reject(says));
		const id = await project();
		const stop = keepFolders();
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(app.internals.invoke).toHaveBeenCalledTimes(1);
		expect(warned).not.toHaveBeenCalled();
		expect(toasts.items).toEqual([]);
		expect(await offered(id)).toBe(false);
		stop();
	});

	it('is offered the folder once it knows it, and asked again after another trouble', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const invoke = app.internals.invoke;
		app.internals.invoke = async () => Promise.reject("That's only for the place on show.");
		const id = await project();
		const stop = keepFolders();
		await vi.advanceTimersByTimeAsync(3000);
		expect(await offered(id)).toBe(false);
		app.internals.invoke = invoke;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await offered(id)).toBe(true);
		expect(Object.keys(files(id))).toEqual(['book.md']);
		stop();
		expect(folderApp.known).toBe(false);
	});

	it('is not there in a browser', async () => {
		vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
		const id = await project();
		keepFolders();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await offered(id)).toBe(false);
	});
});

// Last, since it loads the app's code a second time.
it('is still on for a project made here when the page was loaded again before the first look', async () => {
	app.local = false;
	const id = await project();
	const rows = JSON.parse(JSON.stringify([...replica().rows.values()]));
	vi.resetModules();
	const again = await import('./folders.svelte');
	const other = await import('../sync/engine.svelte');
	other.engine.sample(ws, rows);
	await again.lookRound();
	expect(app.of(id).on).toBe(true);
	// Once only, and never for the next person who signs in.
	const waits = () => stored.get('preston-made-here');
	expect(waits()).toBeUndefined();
	const next = await project();
	expect(waits()).toContain(next);
	forgetRegistered();
	expect(waits()).toBeUndefined();
});
