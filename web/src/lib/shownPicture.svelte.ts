// Shows a picture of a note, wherever it is: on the server, or waiting on this device to
// be sent there (sync/pictures.ts). The text can hold a picture's address before its file
// is anywhere else, so for one that is neither there are quiet words in its place, and
// the picture by itself once it comes. A waiting one is shown only to whoever added it,
// and only as an image, in which nothing runs and nothing is loaded.
import './styles/picturewords.css';
import { keptAt } from './attachmentUrl';
import { onSignOut } from './forgetting';
import { letGoOf, pictureAddress } from './pictureAddress';
import { blobOf, local } from './sync/db';
import { engine } from './sync/engine.svelte';
import { waiting } from './sync/waiting.svelte';
import { madeAt } from './uuid';

/** How long a picture may be on its way before it is said not to have come, in milliseconds. */
const LATE = 60 * 60_000;
/** How long this device waits to hear of one, before it says anything but that it is on its way. */
const PATIENCE = 10_000;
/** When to ask again for one that did not load, in milliseconds. */
const AGAIN = [2_000, 10_000, 60_000];
/** How long an address of a picture here lasts once nothing shows it: a text drawn anew asks again. */
const LINGER = 5_000;

/** The addresses made for pictures that wait here, and how many show each. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: nothing is drawn from it
const lent = new Map<
	string,
	{ url: Promise<string | null>; users: number; timer?: ReturnType<typeof setTimeout> }
>();
onSignOut(() => [...lent.keys()].forEach(letGo));

function letGo(id: string) {
	const one = lent.get(id);
	clearTimeout(one?.timer);
	lent.delete(id);
	void one?.url.then(letGoOf);
}

async function read(id: string): Promise<string | null> {
	const p = await local.pictures.get(id).catch(() => undefined);
	if (!p || p.user !== (engine.user ?? '')) return null;
	return pictureAddress(blobOf(p)).catch(() => null);
}

/** Borrows the address of a picture that waits here; null when there is none. Give it back. */
function borrow(id: string): { url: Promise<string | null>; giveBack: () => void } {
	let one = lent.get(id);
	if (!one) {
		one = { url: read(id), users: 0 };
		lent.set(id, one);
	}
	const mine = one;
	clearTimeout(mine.timer);
	mine.users++;
	let back = false;
	const giveBack = () => {
		if (back) return;
		back = true;
		if (--mine.users || lent.get(id) !== mine) return;
		mine.timer = setTimeout(() => letGo(id), LINGER);
	};
	void mine.url.then((url) => {
		// None yet: whoever asks next looks again.
		if (!url && lent.get(id) === mine) lent.delete(id);
	});
	return { url: mine.url, giveBack };
}

/** How many pictures of this device have an address now, for the tests. */
export const lentOut = () => lent.size;

/**
 * Shows the picture at one of this Preston's addresses in `img`, or words after it when
 * it can't be shown, and keeps that right until it is stopped.
 */
export function showPicture(img: HTMLImageElement, src: string) {
	let at = $state(src);
	const words = document.createElement('span');
	words.className = 'picture-words';
	let borrowed: ReturnType<typeof borrow> | null = null;
	/** What is in the image now: nothing, what waits here, or what the server has. */
	let shows: 'none' | 'here' | 'server' = 'none';

	function show(url: string, from: 'here' | 'server') {
		words.remove();
		img.hidden = false;
		if (img.getAttribute('src') !== url) img.src = url;
		shows = from;
		if (from === 'here') return;
		borrowed?.giveBack();
		borrowed = null;
	}
	/** What the words say, but for the picture's own. */
	let said: [string, string] = ['', ''];
	const write = () => {
		const [what, more] = said;
		words.textContent = `${what}${img.alt ? `: ${img.alt}` : ''}.${more && ` ${more}`}`;
	};
	function say(what: string, more = '') {
		said = [what, more];
		img.hidden = true;
		img.removeAttribute('src');
		shows = 'none';
		write();
		if (words.previousSibling !== img) img.after(words);
	}

	const stop = $effect.root(() => {
		$effect(() => {
			const src = at;
			const kept = keptAt(src);
			const there = !kept || !!engine.replica(kept.ws)?.get(kept.entity, kept.id);
			const here = !there && waiting.has(kept.id);
			const over = new AbortController();
			const { signal } = over;
			const later = (ms: number, run: () => void) => {
				const timer = setTimeout(run, ms);
				signal.addEventListener('abort', () => clearTimeout(timer));
			};

			/** Fetches it apart, and shows it once it is whole. Asks again if it does not come. */
			const fetchIt = (failed: () => void, tries = 0) => {
				const next = new Image();
				next.onload = () => {
					if (!signal.aborted) show(src, 'server');
				};
				next.onerror = () => {
					if (signal.aborted) return;
					failed();
					if (tries < AGAIN.length) later(AGAIN[tries], () => fetchIt(failed, tries + 1));
				};
				next.src = src;
			};
			const cantLoad = () => {
				if (shows !== 'here')
					say(
						navigator.onLine === false
							? 'This picture needs a connection'
							: 'This picture could not be loaded'
					);
			};

			if (there) {
				if (shows === 'server' || (shows === 'none' && !words.parentNode)) {
					if (shows === 'none') show(src, 'server');
					const bad = () => {
						cantLoad();
						later(AGAIN[0], () => fetchIt(cantLoad, 1));
					};
					img.addEventListener('error', bad, { signal });
				} else fetchIt(cantLoad);
				window.addEventListener('online', () => shows !== 'server' && fetchIt(cantLoad), {
					signal
				});
			} else if (shows !== 'here' || !here) {
				const began = Date.now();
				const missing = () => {
					say('Picture on its way');
					const age = Date.now() - (madeAt(kept.id) ?? 0);
					if (age < LATE) return later(LATE - age, missing);
					// The server may have it all the same, of a note this person does not see.
					fetchIt(() =>
						later(Math.max(0, began + PATIENCE - Date.now()), () =>
							say('This picture has not come', 'It may still be on the device it was added on.')
						)
					);
				};
				const look = async () => {
					const one = borrow(kept.id);
					const url = await one.url;
					if (signal.aborted || !url) one.giveBack();
					if (signal.aborted) return;
					if (!url) return missing();
					borrowed?.giveBack();
					borrowed = one;
					show(url, 'here');
				};
				// Sent from another tab, its row may be a moment behind.
				if (shows === 'here') later(PATIENCE, missing);
				else void look();
			}
			return () => over.abort();
		});
	});

	return {
		/** Shows another picture, or the same with other words. */
		update(next: string) {
			if (next === at) return write();
			borrowed?.giveBack();
			borrowed = null;
			shows = 'none';
			words.remove();
			img.hidden = false;
			img.removeAttribute('src');
			at = next;
		},
		destroy() {
			stop();
			words.remove();
			borrowed?.giveBack();
			borrowed = null;
		}
	};
}
