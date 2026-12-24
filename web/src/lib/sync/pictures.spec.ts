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
/** What ends the upload that was begun last. */
let signal: AbortSignal | undefined;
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

const { api, ApiError } = await import('../api/client');
const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { toasts } = await import('../toasts.svelte');
const { createSubnotebook } = await import('./data');
const { forgetRegistered } = await import('../forgetting');
const { recoveredDB } = await import('../recovered/store');
const { fileUrl } = await import('../attachmentUrl');
const { madeAt } = await import('../uuid');
const {
	dropPictures,
	keepFile,
	fileOfNote,
	readFile,
	restoreFiles,
	keepPicture,
	leaveNotes,
	sendPictures,
	trashPictures,
	versionOf
} = await import('./pictures');

/** Takes a file, as the server does, or answers as it was told to. */
async function upload(
	url: string,
	init: { body: FormData; signal: AbortSignal }
): Promise<Response> {
	signal = init.signal;
	if (!online) throw new TypeError('offline');
	const field = (name: string) => String(init.body.get(name));
	const { name } = init.body.get('file') as File;
	const other = await answer(name);
	if (other) return other;
	uploads.push(name);
	const [, note, by] =
		/^\/api\/v1\/notebooks\/w1\/notes\/([\w-]+)\/attachments(?:\?user=(\w+))?$/.exec(url) ?? [];
	if (by) expect(by).toBe(engine.user);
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
/** Until nothing is being sent, without asking for anything to be. */
const sendingNow = async () => {
	for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
};
const waiting = async () => (await local.pictures.toArray()).map((p) => p.name).sort();
/** Whether a picture's file is in the trash; undefined when there is no file. */
const trashed = (src: string) => {
	const replica = engine.replica(ws)!;
	const file = replica.get('file_version', versionOf(src)!.id)?.values.file_id as string;
	return file && replica.file(file)!.deletedAt;
};
const said = () => toasts.items.map((t) => t.message);

/** One for all: what sends pictures listens to it once. */
const page = new EventTarget();
beforeEach(async () => {
	vi.stubGlobal('window', page);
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
	signal = undefined;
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
	engine.user = null;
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

	it('are held to the server’s own rules where this device keeps them once they are sent', async () => {
		const held = new Map<string, Response>();
		vi.stubGlobal('caches', {
			open: async () => ({ put: async (at: string, r: Response) => void held.set(at, r) })
		});
		online = false;
		const kinds = {
			'map.svg': 'image/svg+xml',
			'page.html': 'text/html',
			'tide.mp3': 'audio/mpeg'
		};
		for (const [name, mime] of Object.entries(kinds))
			await keepFile(ws, { name, mime, bytes: new Blob(['x']), subnotebook, folder: null });
		online = true;
		await sendPictures();
		const headers = [...held.values()].map((r) => r.headers);
		expect(headers.map((h) => h.get('Content-Type')).sort()).toEqual([
			'application/octet-stream',
			'audio/mpeg',
			'image/svg+xml'
		]);
		for (const h of headers) {
			expect(h.get('Content-Security-Policy')).toMatch(/default-src 'none'.*sandbox/);
			expect(h.get('Content-Security-Policy')).not.toMatch(/img-src|script/);
			expect(h.get('X-Content-Type-Options')).toBe('nosniff');
			const isPage = h.get('Content-Type') === 'application/octet-stream';
			expect(h.get('Content-Disposition')).toBe(isPage ? 'attachment' : 'inline');
		}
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

	it('are not uploaded again when only the news of them did not come through', async () => {
		await keep('boat.png');
		const GET = vi.spyOn(api, 'GET').mockRejectedValue(new ApiError('internal', 'Broken.', 500));
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
		expect(await waiting()).toEqual(['boat.png']);
		await sendPictures();
		GET.mockRestore();
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
		expect(await waiting()).toEqual([]);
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

describe('a picture that fails to go', () => {
	/** How many seconds have gone by, and when each try was. */
	let now = 0;
	let tries: number[] = [];
	/** Fails each try until told otherwise, in the way given. */
	const failing = (how: () => Response | Promise<Response>) =>
		(answer = () => {
			tries.push(now);
			return how();
		});
	const nothing = () => Promise.reject(new TypeError('Failed to fetch'));
	const pass = async (seconds: number) => {
		for (const end = now + seconds; now < end;) {
			now++;
			vi.advanceTimersByTime(1000);
			// What was begun goes on in steps of its own.
			await sendingNow();
		}
	};
	beforeEach(async () => {
		now = 0;
		tries = [];
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	});
	afterEach(() => void vi.useRealTimers());

	it('as the connection comes back is tried again in a moment', async () => {
		await keep('boat.png');
		window.dispatchEvent(new Event('online'));
		failing(nothing);
		await sendPictures();
		expect(tries).toEqual([0]);
		answer = () => null;
		await pass(2);
		expect(uploads).toEqual(['boat.png']);
	});

	it('is tried less and less often while the server is away, however many wait', async () => {
		await keep('boat.png', 'map.png', 'inn.png', 'sea.png');
		window.dispatchEvent(new Event('online'));
		failing(nothing);
		await sendPictures();
		await pass(60);
		const minute = tries.length;
		await pass(59 * 60);
		expect(minute).toBeLessThanOrEqual(8);
		expect(tries.length).toBeLessThanOrEqual(18);
		// And never more than ten minutes apart.
		expect(Math.max(...tries.slice(1).map((t, i) => t - tries[i]))).toBeLessThanOrEqual(601);
	});

	it('is tried soon again once there is a connection, however long there was none', async () => {
		await keep('boat.png');
		failing(nothing);
		await sendPictures();
		await pass(3600);
		tries = [];
		window.dispatchEvent(new Event('online'));
		await sendingNow();
		const back = now;
		await pass(5);
		expect(tries.map((t) => t - back)).toEqual([0, 1, 3]);
	});

	it('and an edit too, also when a try from before fails just after', async () => {
		const cut = vi.spyOn(api, 'POST').mockRejectedValue(new ApiError('network', 'offline', 0));
		await engine.mutate(ws, 'subnotebook', 's1', { name: 'Harbor' });
		// Its own try, a moment after it was made, is over.
		await vi.waitFor(() => expect(cut).toHaveBeenCalled());
		// The wait has grown to half a minute by then.
		for (let i = 0; i < 8; i++) await engine.flush();
		window.dispatchEvent(new Event('online'));
		await engine.flush();
		cut.mockRestore();
		// The clock goes on as it looks: two seconds, of the thirty there were to wait.
		const isSent = () => expect(changes.some((c) => c.id === 's1')).toBe(true);
		await vi.waitFor(isSent, { timeout: 2000 });
	});

	it('is not sent again at once to a server that answers that it is busy', async () => {
		await keep('boat.png');
		window.dispatchEvent(new Event('online'));
		failing(() => new Response('', { status: 502 }));
		await sendPictures();
		await pass(29);
		expect(tries).toEqual([0]);
		await pass(2);
		expect(tries).toHaveLength(2);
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

describe('pictures put in a note', () => {
	const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	const file = (name: string, what: BlobPart = new Uint8Array(PNG), type = 'image/png') =>
		new File([what], name, { type });
	const write = (note: string, values: Record<string, unknown> = {}) =>
		engine.mutate(ws, 'note', note, { title: 'Harbor', sort_key: 'a0', ...values });
	/** Puts pictures in a note with no connection. */
	async function put(note: string, ...names: string[]) {
		online = false;
		const ids: string[] = [];
		for (const name of names) ids.push(await keepPicture(ws, note, file(name)));
		online = true;
		return ids;
	}
	const recovered = async (user = 'ada') =>
		(await recoveredDB.texts.toArray())
			.filter((r) => r.user === user)
			.map((r) => [r.name, r.file?.name, r.why]);
	/** Another device of someone else's changes a note, each time later. */
	let others = 0;
	const elsewhere = async (note: string, fields: Record<string, unknown>) => {
		const at = Date.now() + 60_000 * ++others;
		change('note', note, fields, `${String(at).padStart(15, '0')}-0000-other`);
		await engine.pull(ws);
	};

	beforeEach(async () => {
		engine.user = 'ada';
		await recoveredDB.texts.clear();
		await write('note-1');
		await engine.flush();
	});

	it('are here at once, know when they were taken in, and go up as that person’s', async () => {
		const [id] = await put('note-1', 'boat.png');
		expect(Date.now() - madeAt(id)!).toBeLessThan(5000);
		expect(await local.pictures.get(id)).toMatchObject({ user: 'ada', note: 'note-1' });
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
		expect(await waiting()).toEqual([]);
		expect(engine.replica(ws)!.get('note_attachment', id)?.values.note_id).toBe('note-1');
	});

	it('are pictures by what they hold, whatever they say they are', async () => {
		const svg = (words: string) => file('map.svg', words, 'image/svg+xml');
		for (const good of [
			'<svg xmlns="http://www.w3.org/2000/svg"/>',
			'\ufeff<?xml version="1.0"?>\n<!-- a <b> -->\n<!DOCTYPE svg PUBLIC "x" "y">\n<svg>'
		])
			await expect(keepPicture(ws, 'note-1', svg(good))).resolves.toBeTruthy();
		for (const bad of ['<html><svg/></html>', 'svg', '', '<!-- <svg> --> words', '<svgx>'])
			await expect(keepPicture(ws, 'note-1', svg(bad))).rejects.toThrow(
				'map.svg is not a picture that Preston can show.'
			);
		await expect(keepPicture(ws, 'note-1', file('fake.png', '<script>'))).rejects.toThrow(
			'fake.png is not a picture'
		);
		expect(await waiting()).toEqual(['map.svg', 'map.svg']);
	});

	it('are not taken in when they can’t be read, or there is no room, and it is said', async () => {
		const gone = file('gone.png');
		gone.arrayBuffer = () => Promise.reject(new DOMException('moved', 'NotReadableError'));
		await expect(keepPicture(ws, 'note-1', gone)).rejects.toThrow('gone.png could not be read.');
		vi.spyOn(local.pictures, 'bulkPut').mockImplementation((() =>
			Promise.reject(new DOMException('full', 'QuotaExceededError'))) as never);
		await expect(keepPicture(ws, 'note-1', file('big.png'))).rejects.toThrow(
			'big.png could not be added. This device has no room'
		);
		expect(await waiting()).toEqual([]);
	});

	it('of someone else are neither sent nor put anywhere', async () => {
		const [id] = await put('note-1', 'boat.png');
		await local.pictures.update(id, { user: 'dana' });
		await sendPictures();
		await leaveNotes(ws, 'all');
		expect(uploads).toEqual([]);
		expect(await waiting()).toEqual(['boat.png']);
		expect(await recovered()).toEqual([]);
	});

	it('stay when the browser has signed in as someone else', async () => {
		await put('note-1', 'boat.png', 'map.png');
		const other = vi.spyOn(engine, 'onOtherUser').mockImplementation(() => {});
		answer = () => Response.json({ error: 'other_user', message: 'No.' }, { status: 409 });
		await sendPictures();
		expect(other).toHaveBeenCalledTimes(1);
		expect(await waiting()).toEqual(['boat.png', 'map.png']);
		expect(said()).toEqual([]);
	});

	it('are sent once, asked for twice at a time, also where there are no locks', async () => {
		vi.stubGlobal('navigator', {});
		await put('note-1', 'boat.png', 'map.png');
		await Promise.all([sendPictures(), sendPictures(), sendPictures()]);
		expect(uploads.sort()).toEqual(['boat.png', 'map.png']);
	});

	it('wait for a note someone else locked or deleted, and it is said once', async () => {
		await put('note-1', 'boat.png');
		await elsewhere('note-1', { locked_by: 'owen', locked_at: '2027-01-01T00:00:00Z' });
		await sendPictures();
		await sendPictures();
		expect(uploads).toEqual([]);
		expect(said()).toEqual([
			'boat.png is not uploaded yet: "Harbor" is locked. It is sent when the note is unlocked.'
		]);
		await elsewhere('note-1', { locked_by: null, deleted_at: '2027-01-01T00:00:00Z' });
		await sendPictures();
		expect(said()[1]).toContain('is in the trash. It is sent if the note is brought back.');
		await elsewhere('note-1', { deleted_at: null });
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
	});

	it('go to Recovered text with the note, but not one that another note has too', async () => {
		const [, map] = await put('note-1', 'boat.png', 'map.png');
		await write('note-2', { body: `![map](${fileUrl(ws, map)})` });
		await engine.flush();
		changes.push({ entity: 'note', id: 'note-1', fields: {}, clocks: {}, gone: true } as never);
		await engine.pull(ws);
		await vi.waitFor(async () => expect(await waiting()).toEqual(['map.png']));
		expect(await recovered()).toEqual([['boat.png', 'boat.png', expect.stringContaining('moved')]]);
		await vi.waitFor(() =>
			expect(said()).toEqual([
				expect.stringMatching(/^boat\.png could not be uploaded\..*It is kept in Recovered text\.$/)
			])
		);
		await sendPictures();
		expect(uploads).toEqual(['map.png']);
		expect(engine.replica(ws)!.get('note_attachment', map)?.values.note_id).toBe('note-2');
	});

	it('are said to go there once, also when a try to send them comes on it at the same time', async () => {
		await put('note-1', 'boat.png');
		changes.push({ entity: 'note', id: 'note-1', fields: {}, clocks: {}, gone: true } as never);
		// The pull lets go of the note, and of its pictures; so does each of these.
		await Promise.all([
			engine.pull(ws),
			sendPictures(),
			leaveNotes(ws, new Set(['note-1'])),
			leaveNotes(ws, new Set(['note-1']))
		]);
		await vi.waitFor(() => expect(said()).toHaveLength(1));
		await new Promise((ok) => setTimeout(ok, 50));
		expect(said()).toHaveLength(1);
		expect(await recovered()).toHaveLength(1);
		expect(await waiting()).toEqual([]);
	});

	it('the server does not take for good go to Recovered text, and what is in between is not it', async () => {
		await put('note-1', 'boat.png');
		// A sign-in page of the network's, say.
		answer = () => new Response('<html>', { status: 403 });
		await sendPictures();
		expect(await waiting()).toEqual(['boat.png']);
		expect(await recovered()).toEqual([]);
		forgetRegistered();
		answer = () =>
			Response.json({ error: 'not_allowed', message: 'You may only read here.' }, { status: 403 });
		await sendPictures();
		expect(await waiting()).toEqual([]);
		expect(await recovered()).toEqual([['boat.png', 'boat.png', 'You may only read here.']]);
	});

	it('that could not go are tried after the others', async () => {
		await put('note-1', 'huge.png', 'boat.png', 'map.png');
		answer = (name) => {
			if (name === 'huge.png') throw new TypeError('cut off');
			return null;
		};
		await sendPictures();
		await sendPictures();
		expect(uploads.sort()).toEqual(['boat.png', 'map.png']);
		answer = () => null;
		await sendPictures();
		expect(await waiting()).toEqual([]);
	});

	it('end with the connection they were going up on, and go again', async () => {
		await put('note-1', 'boat.png');
		answer = () =>
			new Promise((_, no) => signal!.addEventListener('abort', () => no(new Error('ended'))));
		const sent = sendPictures();
		await vi.waitFor(() => expect(signal?.aborted).toBe(false));
		window.dispatchEvent(new Event('offline'));
		await sent;
		expect(await waiting()).toEqual(['boat.png']);
		answer = () => null;
		await sendPictures();
		expect(uploads).toEqual(['boat.png']);
	});
});
