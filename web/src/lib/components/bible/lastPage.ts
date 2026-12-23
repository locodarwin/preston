// The page last open in each project's and series' bible and notes, so each
// opens where it was left. Kept on this device, since another may be
// somewhere else. Under a preston. key, so signing out forgets it.
const KEY = 'preston.pages.last';
const KEEP = 200;

function read(): Record<string, string> {
	try {
		const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		return v && typeof v === 'object' && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string'))
			: {};
	} catch {
		return {};
	}
}

/** The page last open where `where` names: an owner's ID and the kind of space. */
export const lastPage = (where: string): string | null => read()[where] ?? null;

export function notePage(where: string, pageId: string): void {
	const all = read();
	if (all[where] === pageId) return;
	delete all[where];
	all[where] = pageId;
	try {
		localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-KEEP))));
	} catch {
		// Not remembered, then.
	}
}
