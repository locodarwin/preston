// Files kept on the device once they have been fetched, so they still open
// offline. The service worker fills this cache; signing out empties it, along
// with everything else but the app (signout.ts).

import { fileUrl } from './attachmentUrl';

export const FILES_CACHE = 'preston-files';

/** Beyond this, the files held longest go first. */
export const FILES_LIMIT = 500 * 1024 * 1024;

// A note's attachment, or a version of a file in Files.
const FILE_PATH = /^\/api\/v1\/notebooks\/([^/]+)\/(?:attachments|file-versions)\/([^/]+)\/file$/;
const AVATAR_PATH = /^\/api\/v1\/avatars\/[^/]+$/;

/** What is kept as it is fetched: files, and people's pictures. */
export const isFilePath = (path: string) => FILE_PATH.test(path) || AVATAR_PATH.test(path);

/** What the server shows in a tab of its own. Everything else is only ever a download. */
const SHOWN =
	/^(?:image\/(?:png|jpeg|gif|webp|svg\+xml)|application\/pdf|(?:audio|video)\/[\w.+-]+)$/;

/**
 * A file put in the cache by the app, as the server would send it (its sync.go): never
 * a page of this Preston, whatever it says it is, and nothing in it runs or loads anything.
 */
export function asServed(file: Blob, mime: string): Response {
	const isShown = SHOWN.test(mime);
	return new Response(file, {
		headers: {
			'Content-Type': isShown ? mime : 'application/octet-stream',
			'Content-Length': String(file.size),
			'Content-Disposition': isShown ? 'inline' : 'attachment',
			'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			'X-Content-Type-Options': 'nosniff'
		}
	});
}

/** What to let go of, given what is held, oldest first, to come within the limit. */
export function overLimit<T extends { size: number }>(held: T[], limit = FILES_LIMIT): T[] {
	let total = held.reduce((sum, f) => sum + f.size, 0);
	const out: T[] = [];
	for (const file of held) {
		if (total <= limit) break;
		out.push(file);
		total -= file.size;
	}
	return out;
}

/** Lets go of a notebook's files, when this device stops holding that notebook. */
export function forgetFiles(ws: string): Promise<void> {
	return forgetWhere((path) => FILE_PATH.exec(path)?.[1] === ws);
}

/** Lets go of the files of a notebook that this device has no row of: they are not this person's to see. */
export function forgetFilesBut(ws: string, isHeld: (id: string) => boolean): Promise<void> {
	return forgetWhere((path) => {
		const [, notebook, id] = FILE_PATH.exec(path) ?? [];
		return notebook === ws && !isHeld(id);
	});
}

/** Lets go of the files of notes this person can't see any more, by their attachments. */
export function forgetNoteFiles(ws: string, attachments: string[]): Promise<void> {
	if (!attachments.length) return Promise.resolve();
	const paths = new Set(attachments.map((id) => fileUrl(ws, id)));
	return forgetWhere((path) => paths.has(path));
}

async function forgetWhere(is: (path: string) => boolean): Promise<void> {
	try {
		if (typeof caches === 'undefined' || !(await caches.has(FILES_CACHE))) return;
		const cache = await caches.open(FILES_CACHE);
		for (const key of await cache.keys())
			if (is(new URL(key.url).pathname)) await cache.delete(key);
	} catch {
		// Storage blocked: there is nothing held to let go of.
	}
}
