// Pictures put in a book's text: pasted, dropped, or brought in by an import.
// Each becomes a file in its project. Its address is known at once, since the
// device chooses the IDs of the file and its version, so the text can hold it
// and be saved while the picture itself waits here to be sent, offline as well.
// The files an import brings to a bible wait here too: each is its page's own.
import { fileUrl } from '../../attachmentUrl';
import { FILES_CACHE } from '../../fileCache';
import { freeName, versionUrl } from '../../files';
import { onSignOut } from '../../forgetting';
import { MAX_UPLOAD } from '../../uploads';
import { uuid } from '../../uuid';
import { local, type Picture } from '../db';
import { engine } from '../engine.svelte';

/** A picture on its way in. */
export interface NewPicture {
	name: string;
	mime: string;
	bytes: Blob | Uint8Array;
}
/** Where a picture is in the text, or why it was not taken. */
export type Kept = { src: string } | { refused: string };

const TYPES: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp'
};
/** How long to wait after a failure that may pass, in milliseconds. */
const AGAIN = 30_000;
/** How long an import may take to write what its files belong to, in milliseconds. */
const ABANDONED = 24 * 60 * 60 * 1000;

const ADDRESS = /^\/api\/v1\/libraries\/([\w-]{1,64})\/file-versions\/([\w-]{1,64})\/file$/;

/** The library and version an address of this app's names, or null for any other. */
export function versionOf(src: string): { ws: string; id: string } | null {
	const m = ADDRESS.exec(src);
	return m && { ws: m[1], id: m[2] };
}

/** What a picture is by how it begins, whatever it says it is. */
export function kindOfPicture(b: Uint8Array): string | null {
	const is = (at: number, ...bytes: number[]) => bytes.every((x, i) => b[at + i] === x);
	if (is(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
	if (is(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
	if (is(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
	if (is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
	return null;
}

/** Pictures waiting to be sent, by address, as the page can show them. */
const shown = new Map<string, string>();
/** An address the page can load a waiting picture from, or null when it is not one. */
export const waitingUrl = (src: string): string | null => shown.get(src) ?? null;

const addressOf = (p: Pick<Picture, 'ws' | 'id' | 'page'>) =>
	p.page ? fileUrl(p.ws, p.id) : versionUrl(p.ws, p.id);

/** A waiting picture's bytes, however this browser stores them. */
const blobOf = (p: Picture): Blob =>
	p.bytes instanceof Blob ? p.bytes : new Blob([p.bytes], { type: p.mime });

/** Keeps pictures on this device: as Blobs, or as bytes where no Blob can be stored. */
export async function storePictures(rows: Picture[]): Promise<void> {
	try {
		await local.pictures.bulkPut(rows);
	} catch (err) {
		const plain = await Promise.all(
			rows.map(async (p) => ({ ...p, bytes: await blobOf(p).arrayBuffer() }))
		);
		// Whatever else was wrong, such as no room, is so again, and is said.
		console.warn('Preston: pictures are kept as bytes here:', err);
		await local.pictures.bulkPut(plain);
	}
}

function show(p: Picture) {
	const src = addressOf(p);
	if (p.mime.startsWith('image/') && !shown.has(src))
		shown.set(src, URL.createObjectURL(blobOf(p)));
}

function forgetShown() {
	for (const url of shown.values()) URL.revokeObjectURL(url);
	shown.clear();
}
onSignOut(forgetShown);

/** Makes the waiting pictures of a library ready to be shown, before its text is. */
export async function readWaiting(ws: string): Promise<void> {
	try {
		for (const p of await local.pictures.where('ws').equals(ws).toArray()) show(p);
	} catch (err) {
		console.warn('Preston: pictures waiting to be sent could not be read:', err);
	}
}

/**
 * Takes pictures into a project. Each is on this device when this resolves,
 * and is sent when it can be. The answers are in the order asked.
 */
export async function keepPictures(
	ws: string,
	projectId: string,
	files: NewPicture[]
): Promise<Kept[]> {
	const out: Kept[] = [];
	const rows: Picture[] = [];
	const taken = [
		...(engine.replica(ws)?.files(projectId, null) ?? []).map((f) => f.name),
		...(await local.pictures.where('ws').equals(ws).toArray()).map((p) => p.name)
	];
	for (const f of files) {
		const blob = f.bytes instanceof Blob ? f.bytes : new Blob([f.bytes as Uint8Array<ArrayBuffer>]);
		const mime = kindOfPicture(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
		if (!mime) {
			out.push({ refused: 'Pictures can be PNG, JPEG, GIF or WebP.' });
			continue;
		}
		if (blob.size > MAX_UPLOAD) {
			out.push({ refused: 'Pictures can be at most 25 MB.' });
			continue;
		}
		// What a screenshot is called by the browser says nothing.
		const base = f.name
			.replace(/^.*[\\/]/, '')
			.replace(/\.[a-z0-9]{1,5}$/i, '')
			.trim();
		const stem = !base || /^image$/i.test(base) ? 'Picture' : base.slice(0, 120);
		const name = freeName(`${stem}.${TYPES[mime]}`, taken);
		taken.push(name);
		const id = uuid();
		rows.push({
			id,
			ws,
			file: uuid(),
			project: projectId,
			name,
			mime,
			bytes: new Blob([blob], { type: mime })
		});
		out.push({ src: versionUrl(ws, id) });
	}
	if (rows.length) {
		await storePictures(rows);
		rows.forEach(show);
		void sendPictures();
	}
	return out;
}

/** A file for a page, still to be put in local.pictures, and where it will be. */
export function fileOfPage(
	ws: string,
	page: string,
	f: { name: string; mime: string; bytes: Blob }
): { picture: Picture; src: string } {
	const picture = { id: uuid(), ws, file: '', project: '', page, ...f };
	return { picture, src: addressOf(picture) };
}

/**
 * Keeps a file of a project, or of the library's own (`project` empty), that
 * an import brings under the name and in the folder it had. The project may
 * still be to come: call sendPictures once it is written.
 */
export async function keepFile(
	ws: string,
	f: { name: string; mime: string; bytes: Blob; project: string; folder: string | null }
): Promise<{ file: string; src: string }> {
	const kind = kindOfPicture(new Uint8Array(await f.bytes.slice(0, 16).arrayBuffer()));
	const mime = kind ?? f.mime;
	const p: Picture = {
		id: uuid(),
		ws,
		file: uuid(),
		project: f.project,
		...(f.folder ? { folder: f.folder } : {}),
		name: f.name,
		mime,
		// Copied out of the file it came in, which may be moved or deleted.
		bytes: new Blob([await f.bytes.arrayBuffer()], { type: mime }),
		since: Date.now()
	};
	await storePictures([p]);
	if (kind) show(p);
	return { file: p.file, src: addressOf(p) };
}

/** Takes back pictures whose text was never saved. One already sent goes to the trash. */
export async function dropPictures(srcs: string[]): Promise<void> {
	await settle(srcs, new Date().toISOString(), true);
}

/**
 * Sends the pictures of an import that was undone to the trash, as of the time
 * its text went there. One not sent yet is still sent, and goes there then:
 * the text can come back, and must find its pictures.
 */
export async function trashPictures(srcs: string[], at: string): Promise<void> {
	await settle(srcs, at, false);
}

async function settle(srcs: string[], at: string, drop: boolean) {
	for (const src of srcs) {
		const v = versionOf(src);
		if (!v) continue;
		const waiting = drop
			? await take(v.id)
			: (await local.pictures.update(v.id, { trash: at })) > 0;
		if (!waiting) await trashFile(v.ws, v.id, at);
	}
}

/** Takes a picture off the list of those that wait, and says how it stood. */
const take = (id: string): Promise<Picture | undefined> =>
	local.transaction('rw', local.pictures, async () => {
		const p = await local.pictures.get(id);
		await local.pictures.delete(id);
		return p;
	});

async function trashFile(ws: string, version: string, at: string) {
	const replica = engine.replica(ws);
	const id = replica?.get('file_version', version)?.values.file_id;
	if (typeof id === 'string' && replica!.file(id)?.deletedAt === null)
		await engine.mutate(ws, 'file', id, { deleted_at: at }, { undoable: false });
}

/** Brings back a project's pictures that went to the trash at one time with their text. */
export async function restorePictures(ws: string, projectId: string, at: string): Promise<void> {
	// The server writes the same time its own way.
	const then = Date.parse(at);
	const same = (time: unknown) => typeof time === 'string' && Date.parse(time) === then;
	const waiting = await local.pictures
		.where('ws')
		.equals(ws)
		.filter((p) => p.project === projectId && same(p.trash))
		.modify({ trash: undefined });
	for (const { entity, id, values } of [...(engine.replica(ws)?.rows.values() ?? [])])
		if (entity === 'file' && values.project_id === projectId && same(values.deleted_at))
			await engine.mutate(ws, 'file', id, { deleted_at: null });
	if (waiting) void sendPictures();
}

/** A file of the library's by its address, waiting or not. Null when it cannot be had now, or is not ours. */
export async function readFile(src: string): Promise<Blob | null> {
	const at = versionOf(src);
	if (!at) return null;
	const waiting = await local.pictures.get(at.id);
	if (waiting) return blobOf(waiting);
	const response =
		(typeof caches === 'undefined'
			? undefined
			: await caches
					.open(FILES_CACHE)
					.then((c) => c.match(src, { ignoreVary: true }))
					.catch(() => undefined)) ?? (await fetch(src).catch(() => undefined));
	return response?.ok ? response.blob() : null;
}

/** Reads a picture in the text, waiting or not. Null when it cannot be had now, or is not one. */
export async function readPicture(
	src: string
): Promise<{ name: string; mime: string; bytes: Uint8Array } | null> {
	const blob = await readFile(src);
	const at = versionOf(src);
	if (!blob || !at) return null;
	const waiting = await local.pictures.get(at.id);
	const bytes = new Uint8Array(await blob.arrayBuffer());
	if (waiting) return { name: waiting.name, mime: waiting.mime, bytes };
	const mime = kindOfPicture(bytes);
	if (!mime) return null;
	const file = engine.replica(at.ws)?.get('file_version', at.id)?.values.file_id;
	const name = typeof file === 'string' ? engine.replica(at.ws)?.file(file)?.name : undefined;
	return { name: name ?? `picture.${TYPES[mime]}`, mime, bytes };
}

let timer: ReturnType<typeof setTimeout> | undefined;
let listening = false;
/** How long until the next try. */
let again = AGAIN;
/** Those the server refused: not sent again until the app is next opened. */
const refused = new Set<string>();
/** Whether the writer has heard that the server takes no pictures for now. */
let saidFull = false;
onSignOut(() => {
	clearTimeout(timer);
	refused.clear();
	saidFull = false;
});

/** Sends the pictures that wait, one tab at a time. Says so when one cannot go. */
export async function sendPictures(): Promise<void> {
	if (!listening && typeof window !== 'undefined') {
		listening = true;
		window.addEventListener('online', () => void sendPictures());
	}
	clearTimeout(timer);
	let later = false;
	again = AGAIN;
	const run = async () => {
		const turnedDown: { name: string; why: string }[] = [];
		try {
			// One at a time: each can be 25 MB.
			for (const id of await local.pictures.toCollection().primaryKeys()) {
				const p = refused.has(id) ? undefined : await local.pictures.get(id);
				if (!p || (await waits(p))) continue;
				const answer = await send(p);
				if (answer === 'sent') continue;
				if (answer === 'later') {
					later = true;
					return;
				}
				refused.add(id);
				turnedDown.push({ name: p.name, why: answer.refused });
			}
			saidFull = false;
		} finally {
			if (turnedDown.length) await sayRefused(turnedDown);
		}
	};
	try {
		if (typeof navigator !== 'undefined' && navigator.locks)
			await navigator.locks.request('preston-pictures', run);
		else await run();
	} catch (err) {
		console.warn('Preston: pictures could not be sent:', err);
		later = true;
	}
	if (later) timer = setTimeout(() => void sendPictures(), again);
}

/** Whether what a picture belongs to is in the trash, and may come back, or is not written yet. */
async function waits(p: Picture): Promise<boolean> {
	const replica = engine.replica(p.ws);
	if (!p.page) {
		const project = p.project ? replica?.anyProject(p.project) : null;
		const folder = p.folder ? replica?.folder(p.folder) : null;
		if (project?.deletedAt || folder?.deletedAt) return true;
		if (!p.since || (project !== undefined && folder !== undefined)) return false;
		// Its import has still to write the project or the folder, or never did.
		if (engine.hasCopy(p.ws) && Date.now() - p.since > ABANDONED) await local.pictures.delete(p.id);
		return true;
	}
	const page = replica?.page(p.page);
	if (page) return !!page.deletedAt;
	// Its import is still to write the page. With none, the page is gone for good.
	const importing = await local.imports.where('ws').equals(p.ws).count();
	if (!importing && engine.hasCopy(p.ws)) await local.pictures.delete(p.id);
	return true;
}

async function sayRefused(all: { name: string; why: string }[]) {
	const { toasts } = await import('../../toasts.svelte');
	const [{ name, why }] = all;
	toasts.error(
		all.length === 1
			? `${name} could not be uploaded. ${why} It stays on this device.`
			: `${all.length} pictures could not be uploaded. ${why} They stay on this device.`
	);
}

async function send(p: Picture): Promise<'sent' | 'later' | { refused: string }> {
	if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'later';
	// Signed out, or as someone else, since: not theirs to send.
	if (!engine.running) return 'later';
	// Its project or page may be as new as it is, and the server must have that first.
	await engine.flush();
	const unsent = await local.outbox
		.where('ws')
		.equals(p.ws)
		.filter(({ op }) =>
			p.page
				? op.entity === 'page' && op.id === p.page
				: (op.entity === 'project' && op.id === p.project) ||
					(op.entity === 'folder' && op.id === p.folder)
		)
		.count();
	if (unsent) return 'later';
	const body = new FormData();
	if (p.page) body.append('attachment_id', p.id);
	else {
		if (p.project) body.append('project_id', p.project);
		if (p.folder) body.append('folder_id', p.folder);
		body.append('file_id', p.file);
		body.append('version_id', p.id);
	}
	const file = blobOf(p);
	body.append('file', file, p.name);
	let res: Response;
	try {
		const to = p.page ? `pages/${p.page}/attachments` : 'file-uploads';
		res = await fetch(`/api/v1/libraries/${p.ws}/${to}`, { method: 'POST', body });
	} catch {
		return 'later';
	}
	const answer = (await res.json().catch(() => ({}))) as {
		message?: string;
		/** A page's file is answered as its row, another with its version. */
		id?: string;
		version?: { id?: string };
	};
	const took = p.page ? answer.id : answer.version?.id;
	const there = () => engine.replica(p.ws)?.get(p.page ? 'page_attachment' : 'file_version', p.id);
	// Sent before and moved to another project since, it is in use, by itself.
	if (res.status === 409) await engine.pull(p.ws);
	if ((res.ok && took === p.id) || (res.status === 409 && there())) {
		await keepInCache(p);
		if (!there()) await engine.pull(p.ws);
		// Until its file is here it waits: sending it again changes nothing.
		if (!there()) return 'later';
		const now = await take(p.id);
		// Undone while it was on its way, or taken back altogether.
		// A page's own goes with its page.
		if (!p.page && (!now || now.trash))
			await trashFile(p.ws, p.id, now?.trash ?? new Date().toISOString());
		return 'sent';
	}
	if (res.status === 503 && answer.message && !saidFull) {
		saidFull = true;
		const { toasts } = await import('../../toasts.svelte');
		toasts.error(
			`Pictures can’t be uploaded now. ${answer.message} They stay on this device until they can.`
		);
	}
	// It may say how long to leave it: a wiki's pictures can be more than an hour takes.
	const wait = Number(res.headers.get('Retry-After'));
	if (wait > 0) again = Math.min(3600, wait) * 1000;
	if ([401, 408, 429].includes(res.status) || res.status >= 500 || res.ok) return 'later';
	return { refused: answer.message ?? 'The server did not take it.' };
}

/** Leaves a sent picture where the service worker looks for files when there is no network. */
async function keepInCache(p: Picture) {
	try {
		const file = blobOf(p);
		if (typeof caches === 'undefined') return;
		const cache = await caches.open(FILES_CACHE);
		await cache.put(
			addressOf(p),
			new Response(file, {
				headers: { 'Content-Type': p.mime, 'Content-Length': String(file.size) }
			})
		);
	} catch {
		// No room, or storage blocked: it comes from the server.
	}
}
