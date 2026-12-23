// The note last open in each subnotebook and in Unfiled, so each opens where it
// was left. Kept on this device, since another may be
// somewhere else. Under a preston. key, so signing out forgets it.
const KEY = 'preston.notes.last';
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

/** The note last open in a place: a subnotebook's ID, or a notebook's Unfiled. */
export const lastNote = (where: string): string | null => read()[where] ?? null;

export function rememberNote(where: string, noteId: string): void {
	const all = read();
	if (all[where] === noteId) return;
	delete all[where];
	all[where] = noteId;
	try {
		localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-KEEP))));
	} catch {
		// Not remembered, then.
	}
}
