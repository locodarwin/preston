// Where there is no service worker to hold the app (plain HTTP at an address on the network),
// its parts are loaded ahead, once the page has settled. The page then has them when the
// connection goes, and the browser's cache for the pages after this one.
import { version } from '$app/env';

/** How long the page is left alone first, in milliseconds. */
const SETTLES = 3000;
const AGAIN = 30_000;
/** How many load at a time. The browser asks for six at most, and the app needs some of those. */
const TOGETHER = 2;

interface Connection {
	saveData?: boolean;
	type?: string;
	effectiveType?: string;
}
/** Whether what is loaded costs money, or time that the rest needs. Then a part comes when it is used. */
const isDear = (c = (navigator as { connection?: Connection }).connection) =>
	!!c && (!!c.saveData || c.type === 'cellular' || /2g|3g/.test(c.effectiveType ?? ''));

/** Whether the page has loaded a file already. Safari doesn't say how that went, and loads it from its cache. */
const isHere = (file: string) =>
	performance
		.getEntriesByName(new URL(file, location.href).href)
		.some((e) => (e as PerformanceResourceTiming).responseStatus === 200);
/** The browser's cache keeps a file of the build for good. */
async function cache(file: string) {
	if (isHere(file)) return;
	const answer = await fetch(file, { priority: 'low' });
	if (!answer.ok) throw new Error(`${file}: ${answer.status}`);
	await answer.arrayBuffer();
}
/** The page itself keeps a module. */
const load = (file: string) =>
	new Promise<unknown>((done, fail) => {
		const link = document.createElement('link');
		link.rel = 'modulepreload';
		link.fetchPriority = 'low';
		link.crossOrigin = '';
		link.href = file;
		link.onload = done;
		link.onerror = () => fail(new Error(`${file} did not load`));
		document.head.append(link);
	});

interface Parts {
	version: string;
	modules: string[];
	files: string[];
}

/** Loads them until the function returned is called. */
export function loadAhead(): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let isOver = false;
	let at = 0;
	const go = async () => {
		if (isOver || isDear()) return;
		try {
			// Written by the build (scripts/later-chunks.mjs). Another build has other files.
			const answer = await fetch('/_app/parts.json', { priority: 'low' });
			const parts = (await answer.json()) as Parts;
			if (parts.version !== version) return;
			const all = [
				...parts.modules.map((file) => () => load(file)),
				...parts.files.map((file) => () => cache(file))
			];
			let failed: unknown;
			const some = async () => {
				while (!isOver && !failed && at < all.length) {
					const mine = at++;
					await all[mine]().catch((err) => {
						failed ??= err;
						at = Math.min(at, mine);
					});
				}
			};
			await Promise.all(Array.from({ length: TOGETHER }, some));
			if (failed) throw failed;
			if (!isOver) document.documentElement.dataset.parts = 'here';
		} catch {
			// The connection is gone, or the server is starting again, perhaps with a new build.
			if (!isOver) timer = setTimeout(go, AGAIN);
		}
	};
	if (!('serviceWorker' in navigator)) timer = setTimeout(go, SETTLES);
	return () => {
		isOver = true;
		clearTimeout(timer);
	};
}
