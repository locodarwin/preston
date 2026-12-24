// The IDs of daily notes, and of the subnotebook they are in, that belong to a row
// nobody can write in any more: it went to another notebook or out of sight, or was
// deleted for good. The server says so, and the next ID is taken.
const KEY = 'preston.daily.used';

/** What the server says of one (syncer.UsedUpCode). */
export const USED_UP = 'id_used_up';

/** How many are kept: they are few, and an old one is learned again. */
const MOST = 200;

function kept(): string[] {
	try {
		const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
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
