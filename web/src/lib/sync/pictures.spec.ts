// Pictures on their way to the server, through the engine as it runs: a
// stand-in for the server takes the edits and the files, and IndexedDB is a
// stand-in too.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op } from './replica.svelte';

const ws = 'w1';
/** What the server has: every change in order, as it tells it. */
let changes: { entity: string; id: string; fields: object; clocks: Record<string, string> }[] = [];
let uploads: string[] = [];
/** Answers an upload in place of taking it. */
let answer: (name: string) => Response | Promise<Response> | null = () => null;
let online = true;
let clock = 0;

function change(entity: string, id: string, fields: Record<string, unknown>, hlc?: string) {
	const at = hlc ?? `${String(Date.now() + ++clock).padStart(15, '0')}-0000-server`;
	const clocks = Object.fromEntries(Object.keys(fields).map((k) => [k, at]));
	changes.push({ entity, id, fields, clocks });
}

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		GET: async (path: string, { params }: { params: { query?: { after: number } } }) => {
			if (!online) throw new TypeError('offline');
			if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', subnotebooks: {}, rows: [] };
			return {
				seq: changes.length,
				more: false,
				changes: changes.slice(params.query?.after ?? 0)
			};
		},
		POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
			if (!online) throw new TypeError('offline');
			for (const op of body.ops) change(op.entity, op.id, op.fields, op.hlc);
			return { results: body.ops.map(({ opId }) => ({ opId, status: 'applied' })) };
		}
	}
}));

const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { toasts } = await import('../toasts.svelte');
const { createSubnotebook } = await import('./data');
const { forgetRegistered } = await import('../forgetting');
const {
	dropPictures,
	keepFile,
	fileOfNote,
	readFile,
	restoreFiles,
	sendPictures,
	trashPictures,
	versionOf,
	waitingUrl
} = await import('./pictures');

/** Takes a file, as the server does, or answers as it was told to. */
async function upload(url: string, init: { body: FormData }): Promise<Response> {
	if (!online) throw new TypeError('offline');
	const field = (name: string) => String(init.body.get(name));
	const { name } = init.body.get('file') as File;
	const other = await answer(name);
	if (other) return other;
	uploads.push(name);
	const note = /^\/api\/v1\/notebooks\/w1\/notes\/([\w-]+)\/attachments$/.exec(url)?.[1];
	if (note) {
		// The server has the note before it takes a file of it.
		expect(changes.some((c) => c.entity === 'note' && c.id === note)).toBe(true);
		const id = field('attachment_id');
		change('note_attachment', id, { note_id: note, filename: name, deleted_at: null });
		return Response.json({ id }, { status: 201 });
	}
	expect(url).toBe(`/api/v1/notebooks/${ws}/file-uploads`);
	const [file, version] = [field('file_id'), field('version_id')];
	if (!changes.some((c) => c.id === version)) {
		change('file', file, {
			subnotebook_id: field('subnotebook_id'),
			folder_id: null,
			name,
			uploaded_by: 'ada',
			deleted_at: null
		});
		change('file_version', version, { file_id: file, number: 1, deleted_at: null });
	}
	return Response.json({ file: { id: file }, version: { id: version } }, { status: 201 });
}
const no = (status: number, message: string) => Response.json({ code: 'x', message }, { status });

const picture = (name: string) => ({
	name,
	mime: 'image/png',
	bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.from(name)])
});
let subnotebook: string;
/** Takes pictures in while offline, so that nothing is sent until asked. */
async function keep(...names: string[]): Promise<string[]> {
	online = false;
	const srcs: string[] = [];
	for (const name of names) {
		const { bytes, ...rest } = picture(name);
		const file = { ...rest, bytes: new Blob([bytes]), subnotebook, folder: null };
		srcs.push((await keepFile(ws, file)).src);
	}
	await sendPictures();
	online = true;
	return srcs;
}
const waiting = async () => (await local.pictures.toArray()).map((p) => p.name).sort();
/** Whether a picture's file is in the trash; undefined when there is no file. */
const trashed = (src: string) => {
	const replica = engine.replica(ws)!;
	const file = replica.get('file_version', versionOf(src)!.id)?.values.file_id as string;
	return file && replica.file(file)!.deletedAt;
};
const said = () => toasts.items.map((t) => t.message);

beforeEach(async () => {
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	vi.stubGlobal('fetch', upload);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	await wipeLocal();
	changes = [];
	uploads = [];
	answer = () => null;
	online = true;
	toasts.items = [];
	await engine.start([ws]);
	subnotebook = await createSubnotebook(ws, { name: 'House' });
	await engine.flush();
});
afterEach(async () => {
	forgetRegistered();
	// What is on its way is let through, or it would find the next test's wipe under it.
	await engine.flush();
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('pictures that wait', () => {
	it('are kept as bytes in a browser that stores no Blob, and sent and shown the same', async () => {
		const put = local.pictures.bulkPut.bind(local.pictures);
		vi.spyOn(local.pictures, 'bulkPut').mockImplementation(((rows: { bytes: unknown }[]) =>
			rows.some((r) => r.bytes instanceof Blob)
				? Promise.reject(new DOMException('Error preparing Blob/File data', 'UnknownError'))
				: put(rows as never)) as never);
		const [boat] = await keep('boat.png');
		expect((await local.pictures.toArray())[0].bytes).toBeInstanceOf(ArrayBuffer);
		expect(waitingUrl(boat)).toMatch(/^blob:/);
		const read = await readFile(boat);
		expect(read!.type).toBe('image/png');
		expect(new Uint8Array(await read!.arrayBuffer())).toEqual(picture('boat.png').bytes);
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
		expect(await waiting()).toEqual([]);
	});

	it('are sent once, and then are files of the subnotebook', async () => {
		const [boat, map] = await keep('boat.png', 'map.png');
		expect(await waiting()).toEqual(['boat.png', 'map.png']);
		await sendPictures();
		await sendPictures();
		expect(uploads.sort()).toEqual(['boat.png', 'map.png']);
		expect(await waiting()).toEqual([]);
		expect([trashed(boat), trashed(map)]).toEqual([null, null]);
		expect(said()).toEqual([]);
	});

	it('go after a subnotebook the server does not have yet', async () => {
		online = false;
		subnotebook = await createSubnotebook(ws, { name: 'New' });
		await keep('boat.png');
		// The files' address answers, and the edits' does not.
		vi.spyOn(engine, 'flush').mockResolvedValue();
		await sendPictures();
		expect(uploads).toEqual([]);
		expect(await waiting()).toEqual(['boat.png']);
		vi.mocked(engine.flush).mockRestore();
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
	});

	it('are not held up by one that is refused, which stays and is told of once', async () => {
		await keep('boat.png', 'map.png', 'inn.png');
		answer = (name) => (name === 'boat.png' ? no(413, 'This notebook is full.') : null);
		await sendPictures();
		expect(uploads.sort()).toEqual(['inn.png', 'map.png']);
		expect(await waiting()).toEqual(['boat.png']);
		expect(said()).toEqual([
			'boat.png could not be uploaded. This notebook is full. It stays on this device.'
		]);
		answer = () => null;
		await sendPictures();
		expect(await waiting()).toEqual(['boat.png']);
		// The app opened again.
		forgetRegistered();
		await sendPictures();
		expect(await waiting()).toEqual([]);
	});

	it('are told of together when several are refused', async () => {
		await keep('boat.png', 'map.png');
		answer = () => no(413, 'This notebook is full.');
		await sendPictures();
		expect(said()).toEqual([
			'2 pictures could not be uploaded. This notebook is full. They stay on this device.'
		]);
	});

	it('wait for a server out of room, and the person hears of it once', async () => {
		await keep('boat.png', 'map.png');
		answer = () => no(503, 'The server is almost out of disk space.');
		await sendPictures();
		await sendPictures();
		expect(said()).toHaveLength(1);
		expect(said()[0]).toContain('almost out of disk space');
		expect(await waiting()).toHaveLength(2);
		answer = () => null;
		await sendPictures();
		expect(await waiting()).toEqual([]);
	});

	it('wait in silence when the server is only busy', async () => {
		await keep('boat.png');
		for (const status of [401, 429, 502]) {
			answer = () => new Response('', { status });
			await sendPictures();
		}
		expect(said()).toEqual([]);
		expect(await waiting()).toEqual(['boat.png']);
	});

	it('are known to be sent when the answer was lost and the file was moved since', async () => {
		const [boat] = await keep('boat.png');
		const p = (await local.pictures.toArray())[0];
		change('file', p.file, { subnotebook_id: 'elsewhere', name: 'boat.png', deleted_at: null });
		change('file_version', p.id, { file_id: p.file, number: 1, deleted_at: null });
		answer = () => no(409, 'That file_id or version_id is in use. Choose others.');
		await sendPictures();
		expect(await waiting()).toEqual([]);
		expect(trashed(boat)).toBeNull();
		expect(said()).toEqual([]);
	});

	it('wait while their subnotebook is in the trash', async () => {
		await keep('boat.png');
		await engine.mutate(ws, 'subnotebook', subnotebook, { deleted_at: new Date().toISOString() });
		await sendPictures();
		expect(uploads).toEqual([]);
		await engine.mutate(ws, 'subnotebook', subnotebook, { deleted_at: null });
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
	});
});

describe('pictures of an import that is undone', () => {
	const at = '2027-03-04T05:06:07.120Z';

	it('go to the trash, sent or not, and come back', async () => {
		const [boat] = await keep('boat.png');
		await sendPictures();
		const [map] = await keep('map.png');
		await trashPictures([boat, map], at);
		expect(trashed(boat)).toBe(at);
		expect(await waiting()).toEqual(['map.png']);
		await sendPictures();
		expect(trashed(map)).toBe(at);
		expect(await waiting()).toEqual([]);
		// As the server writes the same time.
		await restoreFiles(ws, subnotebook, '2027-03-04T05:06:07.12Z');
		expect([trashed(boat), trashed(map)]).toEqual([null, null]);
	});

	it('come back before they were sent, and others in the trash do not', async () => {
		const [boat, map] = await keep('boat.png', 'map.png');
		await trashPictures([boat], at);
		await trashPictures([map], '2027-03-04T05:06:08Z');
		await restoreFiles(ws, subnotebook, at);
		await vi.waitFor(async () => expect(await waiting()).toEqual([]));
		expect(trashed(boat)).toBeNull();
		expect(trashed(map)).toBe('2027-03-04T05:06:08Z');
	});

	it('go there too when they were on their way', async () => {
		const [boat, map] = await keep('boat.png', 'map.png');
		answer = async (name) => {
			if (name === 'boat.png') await trashPictures([boat], at);
			else await dropPictures([map]);
			return null!;
		};
		await sendPictures();
		expect(trashed(boat)).toBe(at);
		expect(trashed(map)).toBeTruthy();
	});

	it('are gone when their text was never saved', async () => {
		const [boat] = await keep('boat.png');
		await dropPictures([boat]);
		await sendPictures();
		expect(uploads).toEqual([]);
		expect(trashed(boat)).toBeUndefined();
	});
});

describe('files of a note', () => {
	const make = async (note: string, name: string) => {
		const made = fileOfNote(ws, note, {
			name,
			mime: 'image/png',
			bytes: new Blob([picture(name).bytes])
		});
		await local.pictures.add(made.picture);
		return made;
	};
	const write = (note: string) => engine.mutate(ws, 'note', note, { title: 'Sam', sort_key: 'a0' });

	it('go up once their note is written, as its own', async () => {
		const { picture: p, src } = await make('note-1', 'sam.png');
		expect(src).toBe(`/api/v1/notebooks/${ws}/attachments/${p.id}/file`);
		await keep('boat.png');
		await sendPictures();
		// Not written yet: it waits, and holds nothing else up.
		expect(uploads).toEqual(['boat.png']);
		await write('note-1');
		await sendPictures();
		expect(uploads).toEqual(['boat.png', 'sam.png']);
		expect(engine.replica(ws)!.get('note_attachment', p.id)?.values.note_id).toBe('note-1');
		expect(await waiting()).toEqual([]);
	});

	it('wait while their note is in the trash, and go when it is gone for good', async () => {
		await write('note-1');
		await engine.mutate(ws, 'note', 'note-1', { deleted_at: new Date().toISOString() });
		await make('note-1', 'sam.png');
		// Of a note that was never written, or has gone since: not kept for ever.
		const old = await make('note-2', 'nobody.png');
		await local.pictures.update(old.picture.id, { since: Date.now() - 48 * 60 * 60 * 1000 });
		await sendPictures();
		expect(uploads).toEqual([]);
		expect(await waiting()).toEqual(['sam.png']);
		await engine.mutate(ws, 'note', 'note-1', { deleted_at: null });
		await sendPictures();
		expect(uploads).toEqual(['sam.png']);
	});
});
