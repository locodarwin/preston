// The books and pages open in an editor in this window, and the fields that save a
// moment after the last key, for the rest of the app: saving what has been typed
// before something reads the rows or the page goes, and word counts that follow the
// typing. Small, and loads neither Yjs nor the editor.
/* eslint-disable svelte/prefer-svelte-reactivity -- plain sets on purpose: only the counts are watched */
import { SvelteMap } from 'svelte/reactivity';

interface OpenBook {
	save: () => void;
	/** Saved when the field is left, and so only as the page or the person goes. */
	leaving?: boolean;
}

const open = new Set<OpenBook>();
const words = new SvelteMap<string, number>();

/** Says that a book, a page or a field is open. Returns how to say it no longer is. */
export function openBook(book: OpenBook): () => void {
	open.add(book);
	return () => void open.delete(book);
}

/**
 * Puts what has been typed and not saved yet into the texts' rows. It is
 * done when it returns: call it before reading the rows, as an export does.
 * With `leaving`, fields still being written in are saved too.
 */
export function saveTyping(leaving = false) {
	for (const book of [...open]) if (leaving || !book.leaving) book.save();
}

// A page going away (a reload, a closed tab, a phone putting it aside) never gets
// to the next save. The desktop app says so too as it closes (main.rs).
if (typeof document !== 'undefined') {
	window.addEventListener('pagehide', () => saveTyping(true));
	document.addEventListener(
		'visibilitychange',
		() => document.visibilityState === 'hidden' && saveTyping(true)
	);
}

/** The words of a section's own text as it is on the page, while its book is open. */
export const liveWords = (sectionId: string): number | undefined => words.get(sectionId);

/** Notes the counts of an open book's sections; an empty list when it closes. */
export function noteWords(counts: Iterable<[string, number]>) {
	const seen = new Set<string>();
	for (const [id, n] of counts) {
		seen.add(id);
		if (words.get(id) !== n) words.set(id, n);
	}
	for (const id of [...words.keys()]) if (!seen.has(id)) words.delete(id);
}
