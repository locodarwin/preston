// The last place in each library on this device, so switching back to a
// library goes where the person was in it, and switching to one never
// keeps an address that belongs to another. Pure, apart from the storage
// (places.svelte.ts does the switching). Kept under a preston. key, so
// signing out forgets it with the rest (signout.ts).

export const PLACES_KEY = 'preston.places';

/** What a library holds, as a place asks it. */
export interface Holds {
	project(id: string): boolean;
	page(id: string): boolean;
}

/** An address as the app has it: its path and its query. */
export type Address = Pick<URL, 'pathname' | 'search'>;

/** The library's own lists: a place in any library. */
const LISTS = ['/', '/unfiled', '/files', '/archive', '/trash'];

/** What an address shows, if it is a place in a library: never Settings or Help. */
export function placeOf(
	pathname: string
): { kind: 'list' } | { kind: 'project'; id: string } | null {
	if (LISTS.includes(pathname)) return { kind: 'list' };
	const m = /^\/projects\/([^/]+)$/.exec(pathname);
	return m ? { kind: 'project', id: decodeURIComponent(m[1]!) } : null;
}

/**
 * The place to remember for an address in a library: its path and query,
 * without what only a link carries (the library, a notification) and
 * without a page the library doesn't hold. Null for an address that is no
 * place, or a project of another library.
 */
export function placeFor(url: Address, holds: Holds): string | null {
	const place = placeOf(url.pathname);
	if (!place) return null;
	if (place.kind === 'project' && !holds.project(place.id)) return null;
	const query = new URLSearchParams(url.search);
	query.delete('ws');
	query.delete('n');
	const page = query.get('page');
	if (page !== null && !holds.page(page)) query.delete('page');
	const search = query.toString();
	return url.pathname + (search ? `?${search}` : '');
}

/**
 * Where switching to a library goes: the place remembered there, if what
 * it shows is still there; else its first page.
 */
export function landing(remembered: string | null | undefined, holds: Holds): string {
	if (!remembered) return '/';
	return placeFor(new URL(remembered, 'http://preston.invalid'), holds) ?? '/';
}

/**
 * Where a link's content is, when the library in view doesn't hold it:
 * the page the address opens, else the project it shows.
 */
export function missing(
	url: Address,
	holds: Holds
): { kind: 'project' | 'page'; id: string } | null {
	const place = placeOf(url.pathname);
	const page = new URLSearchParams(url.search).get('page');
	if (page && !holds.page(page)) return { kind: 'page', id: page };
	if (place?.kind === 'project' && !holds.project(place.id)) return place;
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

/** The place last remembered in a library on this device. */
export function rememberedIn(ws: string): string | null {
	const place = read()[ws];
	return typeof place === 'string' ? place : null;
}

/** Remembers a library's place on this device. */
export function remember(ws: string, place: string): void {
	const all = read();
	if (all[ws] === place) return;
	all[ws] = place;
	try {
		localStorage.setItem(PLACES_KEY, JSON.stringify(all));
	} catch {
		// Storage blocked: switching goes to the library's first page instead.
	}
}
