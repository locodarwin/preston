// The IDs of daily notes, and of the subnotebook they are in, that belong to a row
// nobody can write in any more: it went to another notebook or out of sight, or was
// deleted for good. The server says so, and the next ID is taken.
const KEY = 'preston.daily.used';
/** Those that this device made a note under and was refused, each with its day: nothing of it was ever sent. */
const REFUSED = 'preston.daily.refused';

/** What the server says of one (syncer.UsedUpCode). */
export const USED_UP = 'id_used_up';

/** How many are kept: they are few, and an old one is learned again. */
const MOST = 200;

function kept(key = KEY): string[] {
	try {
		const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
		return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		return [];
	}
}

class UsedUp {
	ids = $state.raw(kept());

	constructor() {
		// Another window heard of one.
		globalThis.window?.addEventListener('storage', (e) => {
			if (e.key === KEY) this.ids = kept();
		});
	}
}
const known = new UsedUp();

export const isUsedUp = (id: string): boolean => known.ids.includes(id);

export function setUsedUp(id: string) {
	if (isUsedUp(id)) return;
	known.ids = [...known.ids, id].slice(-MOST);
	try {
		localStorage.setItem(KEY, JSON.stringify(known.ids));
	} catch {
		// Known until the page goes.
	}
}

/** What was refused in this window, for when it can't be remembered. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- asked at one moment, and drawn nowhere
const here = new Map<string, string>();

/** Says that a day's note could not be made under its ID, so that every window goes on in the next. */
export function setRefused(id: string, day: string) {
	setUsedUp(id);
	here.set(id, day);
	try {
		const all = kept(REFUSED).filter((r) => !r.startsWith(id));
		localStorage.setItem(REFUSED, JSON.stringify([...all, `${id} ${day}`].slice(-MOST)));
	} catch {
		// Known until the page goes.
	}
}

/**
 * The day of a note that this device could not make, if the note is one. It is read as it is
 * now: another window may have heard a moment ago, and what was written here goes along.
 */
export const refusedDay = (id: string | null): string | undefined =>
	id
		? (here.get(id) ??
			kept(REFUSED)
				.find((r) => r.startsWith(`${id} `))
				?.slice(id.length + 1))
		: undefined;
