// The IDs of daily notes, and of the subnotebook they are in, that belong to a row
// nobody can write in any more: it went to another notebook, or was deleted for good and
// stays for a picture that another note shows. The server says so, and the next ID is taken.
const KEY = 'preston.daily.used';

/** What the server says of one (syncer.UsedUpCode). */
export const USED_UP = 'id_used_up';

/** How many are kept: they are few, and an old one is learned again. */
const MOST = 200;

let known: string[] | undefined;
function read(): string[] {
	if (known) return known;
	try {
		const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		known = Array.isArray(kept) ? kept.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		known = [];
	}
	return known;
}

export const isUsedUp = (id: string): boolean => read().includes(id);

export function setUsedUp(id: string) {
	if (isUsedUp(id)) return;
	known = [...read(), id].slice(-MOST);
	try {
		localStorage.setItem(KEY, JSON.stringify(known));
	} catch {
		// Known until the page goes.
	}
}
