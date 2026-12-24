// Pictures put in a note, and files an import brings, on their way to the server. Each
// becomes a note's own, or a file in Files. Its address is known at once, since
// the device chooses its ID, so the text can hold it and be saved while the
// file itself waits here to be sent, offline as well. What shows one is
// shownPicture.svelte.ts.
import { fileUrl, keptAt } from '../attachmentUrl';
import { asServed, FILES_CACHE } from '../fileCache';
import { versionUrl } from '../files';
import { onSignOut } from '../forgetting';
import { shownName } from '../noteName';
import { keep, lostFile, Shelf } from '../recovered/keep';
import { timedUuid, uuid } from '../uuid';
import { blobOf, local, picturesHere, type Picture } from './db';
import { isFrom, rightNow } from './deviceClock';
import { engine } from './engine.svelte';
import type { Replica } from './replica.svelte';
import { waiting } from './waiting.svelte';

/**
 * How long to wait after a failure that may pass, in milliseconds: twice as long after
 * each, up to the last of these. With no answer at all the first tries come quickly, since
 * a connection that is just back can fail for a moment. A server that answers that it
 * can't take it now is left alone for longer: a picture can be 25 MB.
 */
const SOON = 1000;
const AGAIN = 30_000;
const LONGEST = 10 * 60_000;
/** How long until one that the server refused, but may take yet, is sent again. */
const REFUSED = 60 * 60_000;
/** How long an import may take to write what its files belong to, in milliseconds. */
const ABANDONED = 24 * 60 * 60 * 1000;

/** The notebook and version an address of this app's names, or null for any other. */
export function versionOf(src: string): { ws: string; id: string } | null {
	const at = keptAt(src);
	return at?.entity === 'file_version' ? { ws: at.ws, id: at.id } : null;
}

/** What a picture is by how it begins, whatever it says it is. An SVG is words, and has to be asked for. */
export function kindOfPicture(b: Uint8Array): string | null {
	const is = (at: number, ...bytes: number[]) => bytes.every((x, i) => b[at + i] === x);
	if (is(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
	if (is(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
	if (is(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
	if (is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
	return null;
}

const addressOf = (p: Pick<Picture, 'ws' | 'id' | 'note'>) =>
	p.note ? fileUrl(p.ws, p.id) : versionUrl(p.ws, p.id);

/** Whether bytes are one of the images a note can show: an SVG by its first element, as in linkimage.go. */
function isImage(b: Uint8Array): boolean {
	if (kindOfPicture(b)) return true;
	const start = new TextDecoder().decode(b.subarray(0, 4096));
	return /^\s*(<\?xml[^>]*\?>)?(\s|<!--[^]*?-->|<!DOCTYPE[^>[]*(\[[^\]]*\])?\s*>)*<([\w-]+:)?svg[\s>]/i.test(
		start
	);
}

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

/** Why a picture was not taken in, in words for people. */
export class NotTaken extends Error {}
/** There is no room for it on this device. */
export class NoRoom extends NotTaken {}

/**
 * Takes a picture in for a note that is there. It is on this device when this resolves,
 * and is sent when it can be: call sendPictures. Its ID says when that was, so that
 * others, who may have the text before the file, can tell one on its way from one that
 * never came.
 */
export async function keepPicture(ws: string, note: string, file: File): Promise<string> {
	let bytes: ArrayBuffer;
	try {
		// Read whole, and here: the file it came from may be moved or deleted.
		bytes = await file.arrayBuffer();
	} catch (err) {
		console.warn('Preston: a picture could not be read:', err);
		throw new NotTaken(`${file.name} could not be read.`);
	}
	if (!isImage(new Uint8Array(bytes)))
		throw new NotTaken(`${file.name} is not a picture that Preston can show.`);
	const id = timedUuid();
	const user = engine.user ?? '';
	const { name, type: mime } = file;
	const blob = new Blob([bytes], { type: mime });
	const p: Picture = { id, ws, user, file: '', subnotebook: '', note, name, mime, bytes: blob };
	try {
		await storePictures([p]);
	} catch (err) {
		console.warn('Preston: a picture could not be kept on this device:', err);
		throw new NoRoom(
			`${name} could not be added. This device has no room to keep it until it is sent.`
		);
	}
	waiting.add({ id, user, ws, note });
	return id;
}

/**
 * Keeps a sound of a note on this device, to go up as a picture does: call sendPictures.
 * It has the ID that a recording had from its start, or a new one.
 */
export async function keepSound(
	{
		ws,
		note,
		name,
		mime,
		user = engine.user ?? ''
	}: Omit<Partial<Picture>, 'bytes'> & Pick<Picture, 'ws' | 'note' | 'name' | 'mime'>,
	sound: Blob,
	id = timedUuid()
): Promise<string> {
	let bytes: Blob;
	try {
		bytes = new Blob([await sound.arrayBuffer()], { type: mime });
	} catch (err) {
		console.warn('Preston: a sound could not be read:', err);
		throw new NotTaken(`${name} could not be read.`);
	}
	try {
		await storePictures([{ id, ws, user, file: '', subnotebook: '', note, name, mime, bytes }]);
	} catch (err) {
		console.warn('Preston: a sound could not be kept on this device:', err);
		throw new NoRoom(
			`${name} could not be added. This device has no room to keep it until it is sent.`
		);
	}
	waiting.add({ id, user, ws, note });
	return id;
}

/** A file for a note, still to be put in local.pictures, and where it will be. */
export function fileOfNote(
	ws: string,
	note: string,
	f: { name: string; mime: string; bytes: Blob }
): { picture: Picture; src: string } {
	const user = engine.user ?? '';
	const picture = {
		id: timedUuid(),
		ws,
		user,
		file: '',
		subnotebook: '',
		note,
		since: Date.now(),
		...f
	};
	return { picture, src: addressOf(picture) };
}

/**
 * Keeps a file of a subnotebook, or of the notebook's own (`subnotebook` empty), that
 * an import brings under the name and in the folder it had. The subnotebook may
 * still be to come: call sendPictures once it is written.
 */
export async function keepFile(
	ws: string,
	f: { name: string; mime: string; bytes: Blob; subnotebook: string; folder: string | null }
): Promise<{ file: string; src: string }> {
	const kind = kindOfPicture(new Uint8Array(await f.bytes.slice(0, 16).arrayBuffer()));
	const mime = kind ?? f.mime;
	const p: Picture = {
		id: uuid(),
		ws,
		user: engine.user ?? '',
		file: uuid(),
		note: '',
		subnotebook: f.subnotebook,
		...(f.folder ? { folder: f.folder } : {}),
		name: f.name,
		mime,
		// Copied out of the file it came in, which may be moved or deleted.
		bytes: new Blob([await f.bytes.arrayBuffer()], { type: mime }),
		since: Date.now()
	};
	await storePictures([p]);
	return { file: p.file, src: addressOf(p) };
}

/** Takes back pictures whose text was never saved. One already sent goes to the trash. */
export async function dropPictures(srcs: string[]): Promise<void> {
	await settle(srcs, rightNow(), true);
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
async function take(id: string): Promise<Picture | undefined> {
	const was = await local.transaction('rw', local.pictures, async () => {
		const p = await local.pictures.get(id);
		await local.pictures.delete(id);
		return p;
	});
	waiting.drop(id);
	return was;
}

async function trashFile(ws: string, version: string, at: string) {
	const replica = engine.replica(ws);
	const id = replica?.get('file_version', version)?.values.file_id;
	if (typeof id === 'string' && replica!.file(id)?.deletedAt === null)
		await engine.mutate(ws, 'file', id, { deleted_at: at }, { undoable: false });
}

/** Brings back a subnotebook's files that went to the trash at one time with their text. */
export async function restoreFiles(ws: string, subnotebookId: string, at: string): Promise<void> {
	// The server writes the same time its own way.
	const then = Date.parse(at);
	const same = (time: unknown) => typeof time === 'string' && Date.parse(time) === then;
	const waiting = await local.pictures
		.where('ws')
		.equals(ws)
		.filter((p) => p.subnotebook === subnotebookId && same(p.trash))
		.modify({ trash: undefined });
	for (const { entity, id, values } of [...(engine.replica(ws)?.rows.values() ?? [])])
		if (entity === 'file' && values.subnotebook_id === subnotebookId && same(values.deleted_at))
			await engine.mutate(ws, 'file', id, { deleted_at: null });
	if (waiting) void sendPictures();
}

/** A file of the notebook's by its address, waiting or not. Null when it cannot be had now, or is not ours. */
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

let timer: ReturnType<typeof setTimeout> | undefined;
let listening = false;
/** When the next try may be, at the soonest, if the server said so. */
let notBefore = 0;
/** How many times in a row it went on with nothing sent, since there was a connection. */
let inVain = 0;
/** How often each has failed to go: those go last, so that one can't hold up the rest. */
const failed = new Map<string, number>();
/** Those the server refused, and until when they are not sent again. */
const refused = new Map<string, number>();
/** Those the person has heard cannot go for now, and why. */
const told = new Map<string, string>();
/** Whether the person has heard that the server takes no pictures for now. */
let saidFull = false;
onSignOut(() => {
	clearTimeout(timer);
	for (const known of [failed, refused, told]) known.clear();
	notBefore = 0;
	inVain = 0;
	saidFull = false;
});

/** Whether a picture is that of whoever is signed in. */
const isMine = (p: Pick<Picture, 'user'>) => !p.user || p.user === engine.user;

/** What is being sent, and whether it was asked for again meanwhile. */
let sending: Promise<void> | null = null;
let more = false;

/**
 * Sends the pictures that wait, one tab at a time. Says so when one cannot go. With a new
 * reason to think that they will, how often they did not go before no longer counts.
 */
export async function sendPictures(because?: 'new reason'): Promise<void> {
	if (because) inVain = 0;
	if (!listening && typeof window !== 'undefined') {
		listening = true;
		// What was being sent has ended with the connection, or is about to.
		window.addEventListener(
			'online',
			() => void Promise.resolve(sending).then(() => sendPictures('new reason'))
		);
	}
	if (sending) more = true;
	sending ??= (async () => {
		let goesOn;
		do {
			more = false;
			goesOn = await sendAll();
		} while (more && goesOn);
	})().finally(() => (sending = null));
	return sending;
}

/** Sends what it can. False when the server can't be reached now, or has asked to be left alone. */
async function sendAll(): Promise<boolean> {
	clearTimeout(timer);
	// Signed out: whoever signs in next starts it again.
	if (!engine.running) return false;
	const pause = notBefore - Date.now();
	if (pause > 0) {
		timer = setTimeout(() => void sendPictures(), pause);
		return false;
	}
	let reached = true;
	/** How long until the next try; none when there is nothing to try. */
	let again = Infinity;
	/** How long that is the first time, if one failed that may go yet. */
	let first = Infinity;
	const run = async () => {
		const turnedDown: { name: string; why: string }[] = [];
		const lost: { p: Picture; why: string }[] = [];
		try {
			// One at a time: each can be 25 MB.
			const all = await local.pictures.toCollection().primaryKeys();
			for (const id of all.sort((a, b) => (failed.get(a) ?? 0) - (failed.get(b) ?? 0))) {
				const until = refused.get(id) ?? 0;
				if (until > Date.now()) {
					again = Math.min(again, until - Date.now());
					continue;
				}
				const p = await local.pictures.get(id);
				if (!p || !isMine(p) || (await waits(p))) continue;
				const answer = await send(p);
				if (answer === 'sent') {
					for (const known of [failed, refused, told]) known.delete(id);
					saidFull = false;
					inVain = 0;
				} else if (answer === 'later' || answer === 'stop' || answer === 'busy') {
					failed.set(id, (failed.get(id) ?? 0) + 1);
					first = Math.min(first, answer === 'busy' ? AGAIN : SOON);
					if (answer === 'later') continue;
					reached = false;
					return;
				} else if (answer.forGood) {
					// It went on to another note meanwhile (daily/again.ts).
					if (((await local.pictures.get(id))?.note ?? p.note) !== p.note) {
						more = true;
						continue;
					}
					if (!(await waits(p))) lost.push({ p, why: answer.refused });
				} else {
					refused.set(id, Date.now() + REFUSED);
					again = Math.min(again, REFUSED);
					if (told.get(id) !== answer.refused)
						turnedDown.push({ name: p.name, why: answer.refused });
					told.set(id, answer.refused);
				}
			}
		} finally {
			if (turnedDown.length) await sayRefused(turnedDown);
			await setAside(lost);
		}
	};
	try {
		if (typeof navigator !== 'undefined' && navigator.locks)
			await navigator.locks.request('preston-pictures', run);
		else await run();
	} catch (err) {
		console.warn('Preston: pictures could not be sent:', err);
		first = Math.min(first, AGAIN);
	}
	if (first < Infinity) again = Math.min(again, LONGEST, first * 2 ** inVain++);
	const wait = Math.max(again, notBefore - Date.now());
	if (wait < Infinity) timer = setTimeout(() => void sendPictures(), wait);
	return reached;
}

/**
 * Whether what a picture belongs to can't take it now, but may yet: it is in the trash,
 * locked, or not written yet. One whose note is gone goes to another note that has it in
 * its text, or to Recovered text.
 */
async function waits(p: Picture): Promise<boolean> {
	const replica = engine.replica(p.ws);
	if (!p.note) {
		const subnotebook = p.subnotebook ? replica?.anySubnotebook(p.subnotebook) : null;
		const folder = p.folder ? replica?.folder(p.folder) : null;
		if (subnotebook?.deletedAt || folder?.deletedAt) return true;
		if (!p.since || (subnotebook !== undefined && folder !== undefined)) return false;
		// Its import has still to write the subnotebook or the folder, or never did.
		if (engine.hasCopy(p.ws) && Date.now() - p.since > ABANDONED) await take(p.id);
		return true;
	}
	// Until the notebook is here, there is no telling.
	if (!replica || !engine.hasCopy(p.ws)) return true;
	const row = replica.get('note', p.note);
	const note = row?.values;
	if (note && note.deleted_at == null && !note.locked_by) return false;
	if (await moveTo(p, replica, new Set([p.note]))) return false;
	if (row) {
		const [field, why] =
			note?.deleted_at != null
				? ['deleted_at', 'is in the trash. It is sent if the note is brought back.']
				: ['locked_by', 'is locked. It is sent when the note is unlocked.'];
		// Whoever did that here knows.
		if (!isFrom(row.clocks[field], engine.device)) await sayWaits(p, replica, why);
		return true;
	}
	if (!p.since) await setAside([{ p, why: GONE }], replica);
	// Its import has still to write the note, or never did.
	else if (Date.now() - p.since > ABANDONED) await take(p.id);
	return true;
}

/** Makes a picture that of another note with it in its text, copied there while it waited. */
async function moveTo(p: Picture, replica: Replica, but: ReadonlySet<string>): Promise<boolean> {
	const src = addressOf(p);
	const other = [...replica.rows.values()].find(
		(r) =>
			r.entity === 'note' &&
			!but.has(r.id) &&
			r.values.deleted_at == null &&
			!r.values.locked_by &&
			typeof r.values.body === 'string' &&
			r.values.body.includes(src)
	);
	if (!other) return false;
	p.note = other.id;
	return (await local.pictures.update(p.id, { note: other.id })) > 0;
}

const GONE = 'The note it was in was moved to a place you can’t see, or deleted for good.';
const LEFT = 'You are no longer in the notebook it was in.';

/** The last of the pictures being put aside. */
let aside: Promise<unknown> = Promise.resolve();

/**
 * Puts pictures that can't be sent in Recovered text, and says so. It rejects if they
 * could not be kept there, and those are here still. One after the other: a note that goes
 * and a try to send its pictures come on them at the same time, and they are said once.
 */
function setAside(lost: { p: Picture; why: string }[], replica?: Replica): Promise<void> {
	if (!lost.length) return Promise.resolve();
	const done = aside.then(() => putAside(lost, replica));
	aside = done.catch(() => {});
	return done;
}

async function putAside(lost: { p: Picture; why: string }[], replica?: Replica): Promise<void> {
	const user = engine.user ?? '';
	const shelf = await Shelf.of(user);
	const kept: typeof lost = [];
	try {
		for (const one of lost) {
			const { p, why } = one;
			if (!(await local.pictures.get(p.id))) continue;
			const from = replica ?? engine.replica(p.ws);
			if (await keep(user, p.ws, [lostFile(p, why)], from, shelf)) kept.push(one);
			await take(p.id);
		}
	} finally {
		if (kept.length) await sayAside(user, kept);
	}
}

async function sayAside(user: string, kept: { p: Picture; why: string }[]) {
	const { length: n } = kept;
	const what = `${n === 1 ? kept[0].p.name : `${n} pictures`} could not be uploaded. ${kept[0].why}`;
	const where = n === 1 ? 'It is' : 'They are';
	try {
		await (await import('../recovered/notice')).sayRecovered(user, what, where);
	} catch (err) {
		// What gives the way there can't be loaded, or its list read: said all the same.
		console.warn('Preston: said without the way to it:', err);
		const { toasts } = await import('../toasts.svelte');
		toasts.error(`${what} ${where} kept in Recovered text.`);
	}
}

/**
 * Puts this person's pictures still waiting for notes that are leaving this device in
 * Recovered text, but for those that another note has too. It rejects as setAside does.
 */
export async function leaveNotes(
	ws: string,
	notes: ReadonlySet<string> | 'all',
	replica = engine.replica(ws)
): Promise<void> {
	const lost: { p: Picture; why: string }[] = [];
	for (const { id, note } of await picturesHere(ws, engine.user ?? '')) {
		if (notes !== 'all' && !notes.has(note)) continue;
		const p = await local.pictures.get(id);
		if (!p) continue;
		if (notes !== 'all' && replica && (await moveTo(p, replica, notes))) continue;
		lost.push({ p, why: notes === 'all' ? LEFT : GONE });
	}
	await setAside(lost, replica);
}

async function sayRefused(all: { name: string; why: string }[]) {
	const { toasts } = await import('../toasts.svelte');
	const [{ name, why }] = all;
	toasts.error(
		all.length === 1
			? `${name} could not be uploaded. ${why} It stays on this device.`
			: `${all.length} pictures could not be uploaded. ${why} They stay on this device.`
	);
}

/** Says, once, that a picture waits for its note. */
async function sayWaits(p: Picture, replica: Replica, why: string) {
	if (told.get(p.id) === why) return;
	told.set(p.id, why);
	const { toasts } = await import('../toasts.svelte');
	const note = replica.note(p.note);
	toasts.show(`${p.name} is not uploaded yet: "${note ? shownName(note) : ''}" ${why}`, {
		sticky: true,
		closable: true
	});
}

/** What the server answers an upload with. */
interface Answer {
	/** Preston's own name for what is wrong. A proxy's answer has none. */
	error?: string;
	message?: string;
	/** A note's file is answered as its row, another with its version. */
	id?: string;
	version?: { id?: string };
}
/**
 * Sent; to be sent later, and the rest with it when the server can't be reached or is
 * busy; or not taken, for good or for now.
 */
type Sent = 'sent' | 'later' | 'stop' | 'busy' | { refused: string; forGood: boolean };

/** What the server has taken, though its row could not be fetched then. */
const uploaded = new Set<string>();
const isThere = (p: Picture) =>
	!!engine.replica(p.ws)?.get(p.note ? 'note_attachment' : 'file_version', p.id);

/** The server has a picture. It waits here until its row has come too. */
async function landed(p: Picture): Promise<Sent> {
	if (!isThere(p)) await engine.pull(p.ws);
	if (!isThere(p)) {
		// If the server was asked and has no such row, it is to be sent again.
		if (engine.isBehind(p.ws)) uploaded.add(p.id);
		else uploaded.delete(p.id);
		return 'later';
	}
	uploaded.delete(p.id);
	const now = await take(p.id);
	// Undone while it was on its way, or taken back altogether.
	// A note's own goes with its note.
	if (!p.note && (!now || now.trash)) await trashFile(p.ws, p.id, now?.trash ?? rightNow());
	return 'sent';
}

async function send(p: Picture): Promise<Sent> {
	if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'stop';
	// Its subnotebook or note may be as new as it is, and the server must have that first.
	await engine.flush();
	const unsent = await local.outbox
		.where('ws')
		.equals(p.ws)
		.filter(({ op }) =>
			p.note
				? op.entity === 'note' && op.id === p.note
				: (op.entity === 'subnotebook' && op.id === p.subnotebook) ||
					(op.entity === 'folder' && op.id === p.folder)
		)
		.count();
	if (unsent) return 'later';
	// The server has it, and only the news of that did not come through.
	if (uploaded.has(p.id) || isThere(p)) return landed(p);
	const body = new FormData();
	if (p.note) body.append('attachment_id', p.id);
	else {
		if (p.subnotebook) body.append('subnotebook_id', p.subnotebook);
		if (p.folder) body.append('folder_id', p.folder);
		body.append('file_id', p.file);
		body.append('version_id', p.id);
	}
	const file = blobOf(p);
	body.append('file', file, p.name);
	// The browser may have signed in as someone else since, in another tab.
	const by = p.user ? `?user=${encodeURIComponent(p.user)}` : '';
	const to = p.note ? `notes/${p.note}/attachments${by}` : 'file-uploads';
	// One that hangs ends some day, and with the connection it is on. One that is only
	// slow gets there.
	const end = new AbortController();
	const cut = () => end.abort();
	const late = setTimeout(cut, 60_000 + file.size / 10);
	window.addEventListener('offline', cut);
	let res: Response;
	let answer: Answer;
	try {
		const url = `/api/v1/notebooks/${p.ws}/${to}`;
		res = await fetch(url, { method: 'POST', body, signal: end.signal });
		answer = await res.json().catch((err) => {
			// Not JSON, from something in between; or it broke off, and may have been taken.
			if (end.signal.aborted || res.ok) throw err;
			return {};
		});
	} catch (err) {
		console.warn('Preston: a picture is sent again later:', err);
		return 'stop';
	} finally {
		clearTimeout(late);
		window.removeEventListener('offline', cut);
	}
	if (answer.error === 'other_user') {
		engine.onOtherUser();
		return 'stop';
	}
	const took = p.note ? answer.id : answer.version?.id;
	// Sent before and moved to another subnotebook since, it is in use, by itself. And a
	// note the server doesn't have, or not for this person, may have gone meanwhile.
	if ([403, 404, 409].includes(res.status)) await engine.pull(p.ws);
	if ((res.ok && took === p.id) || (res.status === 409 && isThere(p))) {
		await keepInCache(p);
		return landed(p);
	}
	if (res.status === 503 && answer.message && !saidFull) {
		saidFull = true;
		const { toasts } = await import('../toasts.svelte');
		toasts.error(
			`Pictures can’t be uploaded now. ${answer.message} They stay on this device until they can.`
		);
	}
	// It may say how long to leave it: an import's pictures can be more than an hour takes.
	const wait = Number(res.headers.get('Retry-After'));
	if (wait > 0) notBefore = Date.now() + Math.min(3600, wait) * 1000;
	if ([401, 408, 429].includes(res.status) || res.status >= 500 || res.ok) return 'busy';
	// By someone else, a moment ago: a pull says who, and it waits (waits).
	if (answer.error === 'note_locked') return 'later';
	return {
		refused: answer.message ?? 'The server did not take it.',
		// What another program in between says of it need not last.
		forGood: !!answer.error && !!p.note && res.status !== 413
	};
}

/** Leaves a sent picture where the service worker looks for files when there is no network. */
async function keepInCache(p: Picture) {
	try {
		if (typeof caches === 'undefined') return;
		const cache = await caches.open(FILES_CACHE);
		await cache.put(addressOf(p), asServed(blobOf(p), p.mime));
	} catch {
		// No room, or storage blocked: it comes from the server.
	}
}
