// Keeps the app itself available offline. Built assets never change under
// a name, so they come from the cache; pages try the network first and fall
// back to the cached app shell. The API is never cached: data lives in
// IndexedDB, managed by the sync engine. Files are the one exception: each
// one fetched is kept, so it opens offline.
import { assets, immutable } from '$app/manifest';
import { self } from '$app/service-worker';
import { APP_CACHE as CACHE, CLAIM, isAppCache } from '#lib/appCache.js';
import { FILES_CACHE, isFilePath, overLimit } from '#lib/fileCache.js';

const SHELL = '/';
// The kinds of diagram used less load the first time one is drawn, and the
// viewer of PDFs the first time one is opened; each is kept from then on.
// Mermaid and pdf.js are megabytes. The build fills in their files
// (scripts/later-chunks.mjs).
const LATER = new Set('preston:later'.split(','));
// Help's pictures load when a topic is read, so nobody downloads them all for offline use.
const PRECACHE = [
	SHELL,
	...immutable.map((f) => f.path).filter((path) => !LATER.has(path)),
	...assets.map((f) => f.path).filter((path) => !path.startsWith('help-images/'))
];

// A new worker waits until no page of the last one is open. It never takes over before that: in
// the second that takes, Chromium may hand a page that opens to the last worker, and stop it with
// the page unanswered, which then loads forever. Nobody waits for the new build meanwhile. Pages
// come from the server, and offline the worker in charge looks in every cache of the app: this
// one, and the shell in the older ones is made the new one's here.
self.addEventListener('install', (event) => {
	event.waitUntil(
		caches.open(CACHE).then(async (cache) => {
			await cache.addAll(PRECACHE);
			// Oldest first: that of the worker in charge, for the pages open since then, and the last
			// one before this, for those opened since. What came between goes.
			const old = (await caches.keys()).filter((k) => isAppCache(k) && k !== CACHE);
			const kept = [old[0], old.at(-1)].filter((k) => k !== undefined);
			await Promise.all(old.filter((k) => !kept.includes(k)).map((k) => caches.delete(k)));
			for (const k of kept) await (await caches.open(k)).put(SHELL, (await cache.match(SHELL))!);
		})
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			// A new version of the app leaves the person's files where they are.
			.then((keys) =>
				Promise.all(keys.filter((k) => isAppCache(k) && k !== CACHE).map((k) => caches.delete(k)))
			)
			.then(() => self.clients.claim())
	);
});

// A page this worker missed as it started (update.svelte.ts).
self.addEventListener('message', (event) => {
	if (event.data === CLAIM) event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
	const url = new URL(event.request.url);
	if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
	if (isFilePath(url.pathname)) {
		// A download (?download=true) is kept apart from the file as shown.
		event.respondWith(fetchFile(event, url.pathname + url.search));
		return;
	}
	// The API reference at /api/docs is a page of the app: offline it gets
	// the shell, which says the reference needs a connection.
	const apiDocs = url.pathname === '/api/docs' && event.request.mode === 'navigate';
	if (
		(url.pathname.startsWith('/api/') && !apiDocs) ||
		url.pathname === '/healthz' ||
		url.pathname === '/readyz'
	)
		return;

	if (event.request.mode === 'navigate' && url.pathname === '/share') {
		// What a phone shares is in the address (lib/shared.ts): it stays on the phone.
		event.respondWith(
			caches
				.open(CACHE)
				.then((cache) => cache.match(SHELL))
				.then((shell) => shell ?? fetch(event.request))
		);
		return;
	}
	if (event.request.mode === 'navigate') {
		event.respondWith(
			fetch(event.request).catch(async () => (await caches.match(SHELL)) ?? Response.error())
		);
		return;
	}
	event.respondWith(caches.match(event.request).then((hit) => hit ?? fetchApp(event, url)));
});

/** A built file the worker does not hold: one of LATER, or a newer build's. From the network, and kept. */
async function fetchApp(event: FetchEvent, url: URL): Promise<Response> {
	const response = await fetch(event.request);
	if (response.ok && url.pathname.startsWith('/_app/immutable/')) {
		const copy = response.clone();
		event.waitUntil(
			caches
				.open(CACHE)
				.then((cache) => cache.put(event.request, copy))
				.catch(() => undefined)
		);
	}
	return response;
}

/**
 * The network first, so someone who has lost a file is told so, and what this
 * device holds when there is no network.
 */
async function fetchFile(event: FetchEvent, key: string): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(event.request);
	} catch {
		const held = await caches
			.open(FILES_CACHE)
			.then((cache) => cache.match(key, { ignoreVary: true }))
			.catch(() => undefined);
		return held ?? notHeld(event.request);
	}
	if (response.status === 200) event.waitUntil(keepFile(key, response.clone()));
	else if ([401, 403, 404, 410].includes(response.status)) {
		event.waitUntil(caches.open(FILES_CACHE).then((cache) => cache.delete(key)));
	}
	return response;
}

async function keepFile(key: string, response: Response) {
	try {
		const cache = await caches.open(FILES_CACHE);
		// Taken out first, so the order of the keys is the order last fetched.
		await cache.delete(key);
		await cache.put(key, response);
		const held = await Promise.all(
			(await cache.keys()).map(async (request) => {
				const file = await cache.match(request, { ignoreVary: true });
				return { request, size: Number(file?.headers.get('Content-Length')) || 0 };
			})
		);
		await Promise.all(overLimit(held).map((file) => cache.delete(file.request)));
	} catch {
		// No room, or storage blocked: the file still opens this time.
	}
}

/** A file this device never fetched: a page saying so if it opened in a tab. */
function notHeld(request: Request): Response {
	if (request.mode !== 'navigate') return Response.error();
	return new Response(
		'<!doctype html><meta charset="utf-8"><title>Preston</title>' +
			'<p>This file has not been opened on this device, so it needs a connection.</p>',
		{ status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
	);
}
