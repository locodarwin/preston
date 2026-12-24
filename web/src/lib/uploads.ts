// Putting files on a note. A picture for its text is kept on the device and goes up by
// itself (sync/pictures.ts), so it needs no connection. Any other must be on the server
// before it can be used, and does: the new row is pulled at once so it shows.
import { makeNote } from './sync/blankNotes';
import { engine } from './sync/engine.svelte';
import { altOf, fileUrl } from './attachmentUrl';
import { keepPicture, keepSound, NoRoom, sendPictures } from './sync/pictures';
import { toasts } from './toasts.svelte';
export { altOf, attachmentOf, fileUrl, imageAddress, outsideImage } from './attachmentUrl';

/** The largest file the server takes (httpapi.MaxUpload). */
export const MAX_UPLOAD = 25 * 1024 * 1024;

/** The image types the server shows in the browser; the rest download. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'];

/** Whether the browser says it has no connection. */
export const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** An upload that failed, with a message for people. */
export class UploadError extends Error {}

/** Uploads a file to a note and returns its attachment's ID. */
export async function uploadFile(ws: string, noteId: string, file: File): Promise<string> {
	if (file.size > MAX_UPLOAD) throw new UploadError('Files can be at most 25 MB.');
	const body = new FormData();
	body.append('file', file);
	// The note may be new and not on the server yet, or, a quick note with nothing
	// else in it, not made: send it first, or the server answers that there is no
	// such thing.
	makeNote(noteId);
	await engine.flush();
	let res: Response;
	try {
		res = await fetch(`/api/v1/notebooks/${ws}/notes/${noteId}/attachments`, {
			method: 'POST',
			body
		});
	} catch {
		throw new UploadError('Adding a file needs a connection.');
	}
	const out = await res.json().catch(() => ({}));
	if (!res.ok) throw new UploadError(out.message ?? 'The upload failed.');
	await engine.pull(ws);
	return out.id as string;
}

/** An image put in: its attachment and the name it was given. */
export interface PutImage {
	id: string;
	name: string;
}

/**
 * Puts the images among `files` on a note, in order, saying in a toast what was left
 * out or went wrong, and returns those put there. They are on this device then, and go
 * up when they can; with `first`, for what the server must have at once, they are there.
 */
export async function uploadImages(
	ws: string,
	noteId: string,
	files: File[],
	first = false
): Promise<PutImage[]> {
	if (!files.length) return [];
	const wanted = files.filter((f) => IMAGE_TYPES.includes(f.type));
	if (wanted.length < files.length)
		toasts.error(
			wanted.length
				? 'Only the images went in: they can be PNG, JPEG, GIF, WebP or SVG.'
				: 'Images can be PNG, JPEG, GIF, WebP or SVG.'
		);
	if (!wanted.length) return [];
	if (first && offline()) {
		toasts.error(NEEDS_CONNECTION);
		return [];
	}
	const done: PutImage[] = [];
	const wrong: string[] = [];
	const put = first ? uploadFile : keepImage;
	// One at a time: each can be 25 MB.
	for (const file of wanted)
		try {
			done.push({ id: await put(ws, noteId, file), name: file.name });
		} catch (err) {
			wrong.push(err instanceof Error ? err.message : 'The upload failed.');
			// What went wrong with this one is wrong with the rest.
			if (first || err instanceof NoRoom) break;
		}
	if (wrong.length) toasts.error([...new Set(wrong)].join(' '));
	return done;
}

const NEEDS_CONNECTION =
	'This picture needs a connection. Pictures in a note’s text can be added without one.';

/**
 * Keeps an image on this device for a note, to go up by itself. One the device has no
 * room for goes up now, if it can. Returns its attachment's ID.
 */
export async function keepImage(ws: string, noteId: string, file: File): Promise<string> {
	if (file.size > MAX_UPLOAD) throw new UploadError(`${file.name} is too large: 25 MB at most.`);
	makeNote(noteId);
	try {
		const id = await keepPicture(ws, noteId, file);
		void sendPictures('new reason');
		return id;
	} catch (err) {
		if (!(err instanceof NoRoom) || offline()) throw err;
		return await uploadFile(ws, noteId, file).catch(() => {
			throw err;
		});
	}
}

/** Keeps audio files on this device for a note, to go up by themselves, and returns those it took. */
export async function uploadSounds(
	ws: string,
	noteId: string,
	files: File[]
): Promise<{ src: string; name: string }[]> {
	const done: { src: string; name: string }[] = [];
	for (const file of files)
		try {
			if (file.size > MAX_UPLOAD)
				throw new UploadError(`${file.name} is too large: 25 MB at most.`);
			makeNote(noteId);
			const mime = /^audio\//.test(file.type) ? file.type : 'audio/mpeg';
			const id = await keepSound({ ws, note: noteId, name: file.name, mime }, file);
			done.push({ src: fileUrl(ws, id), name: altOf(file.name) || file.name });
		} catch (err) {
			toasts.error(err instanceof Error ? err.message : 'The file could not be added.');
		}
	if (done.length) void sendPictures('new reason');
	return done;
}

/**
 * Has the server fetch an image from another site's address into a
 * note's files, once, and returns it: notes show only images Preston serves.
 */
export async function fetchImage(ws: string, noteId: string, url: string): Promise<PutImage> {
	if (offline()) throw new UploadError('Adding an image needs a connection.');
	makeNote(noteId);
	await engine.flush();
	let res: Response;
	try {
		res = await fetch(`/api/v1/notebooks/${ws}/notes/${noteId}/linked-images`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ url })
		});
	} catch {
		throw new UploadError('Adding an image needs a connection.');
	}
	const out = await res.json().catch(() => ({}));
	if (!res.ok) throw new UploadError(out.message ?? 'The image could not be fetched.');
	await engine.pull(ws);
	return { id: out.id as string, name: (out.fields?.filename as string) ?? 'image' };
}
