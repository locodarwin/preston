// The last place in each notebook on this device, so switching back to a
// notebook goes where the person was in it, and switching to one never
// keeps an address that belongs to another. Pure, apart from the storage
// (places.svelte.ts does the switching). Kept under a preston. key, so
// signing out forgets it with the rest (signout.ts).

export const PLACES_KEY = 'preston.places';

/** What a notebook holds, as a place asks it. */
export interface Holds {
	subnotebook(id: string): boolean;
	note(id: string): boolean;
}

/** An address as the app has it: its path and its query. */
export type Address = Pick<URL, 'pathname' | 'search'>;

/** The notebook's own lists: a place in any notebook, as are each tag's page
 * and each saved search's. */
const LISTS = ['/', '/unfiled', '/today', '/files', '/files/space', '/archive', '/trash', '/tidy'];

/** What an address shows, if it is a place in a notebook: never Settings or Help. */
export function placeOf(
	pathname: string
): { kind: 'list' } | { kind: 'subnotebook'; id: string } | null {
	if (LISTS.includes(pathname) || /^\/tags(\/|$)/.test(pathname)) return { kind: 'list' };
	// One that is gone by then says so.
	if (/^\/searches\/[^/]+$/.test(pathname)) return { kind: 'list' };
	const m = /^\/subnotebooks\/([^/]+)$/.exec(pathname);
	return m ? { kind: 'subnotebook', id: decodeURIComponent(m[1]!) } : null;
}

/**
 * The place to remember for an address in a notebook: its path and query,
 * without what only a link carries (the notebook, a notification) and
 * without a note the notebook doesn't hold. Null for an address that is no
 * place, or a subnotebook of another notebook.
 */
export function placeFor(url: Address, holds: Holds): string | null {
	const place = placeOf(url.pathname);
	if (!place) return null;
	if (place.kind === 'subnotebook' && !holds.subnotebook(place.id)) return null;
	const query = new URLSearchParams(url.search);
	query.delete('ws');
	query.delete('n');
	const note = query.get('note');
	if (note !== null && !holds.note(note)) query.delete('note');
	const search = query.toString();
	return url.pathname + (search ? `?${search}` : '');
}

/**
 * Where switching to a notebook goes: the place remembered there, if what
 * it shows is still there; else its first page.
 */
export function landing(remembered: string | null | undefined, holds: Holds): string {
	if (!remembered) return '/';
	return placeFor(new URL(remembered, 'http://preston.invalid'), holds) ?? '/';
}

/**
 * Where a link's content is, when the notebook in view doesn't hold it:
 * the note the address opens, else the subnotebook it shows.
 */
export function missing(
	url: Address,
	holds: Holds
): { kind: 'subnotebook' | 'note'; id: string } | null {
	const place = placeOf(url.pathname);
	const note = new URLSearchParams(url.search).get('note');
	if (note && !holds.note(note)) return { kind: 'note', id: note };
	if (place?.kind === 'subnotebook' && !holds.subnotebook(place.id)) return place;
	return null;
}

function read(): Record<string, string> {
	try {
		const kept: unknown = JSON.parse(localStorage.getItem(PLACES_KEY) ?? '{}');
		return kept && typeof kept === 'object' && !Array.isArray(kept)
			? (kept as Record<string, string>)
			: {};
	} catch {
		return {};
	}
}

/** The place last remembered in a notebook on this device. */
export function rememberedIn(ws: string): string | null {
	const place = read()[ws];
	return typeof place === 'string' ? place : null;
}

/** Remembers a notebook's place on this device. */
export function remember(ws: string, place: string): void {
	const all = read();
	if (all[ws] === place) return;
	all[ws] = place;
	try {
		localStorage.setItem(PLACES_KEY, JSON.stringify(all));
	} catch {
		// Storage blocked: switching goes to the notebook's first page instead.
	}
}
