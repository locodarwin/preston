// What this device remembers of how notes are read on it, for this person alone: which
// headings are folded, which notes are open only to read, and whether words are counted.
// Loaded with a note. Under preston. keys, so signing out forgets it.
const FOLDS = 'preston.notes.folds';
const READING = 'preston.notes.reading';
const COUNT = 'preston.notes.count';
/** How many notes are remembered: those changed last. */
const KEEP = 300;

function read(key: string): unknown {
	try {
		return JSON.parse(localStorage.getItem(key) ?? 'null');
	} catch {
		return null;
	}
}
function write(key: string, value: unknown) {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Remembered for this visit only.
	}
}
const strings = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** The folded headings of a note, as docs/headingFolds.ts names them: no words of it. */
export const foldsOf = (noteId: string): string[] =>
	strings((read(FOLDS) as Record<string, unknown> | null)?.[noteId]);

export function keepFolds(noteId: string, folds: string[]) {
	const had = read(FOLDS);
	const all = had && typeof had === 'object' && !Array.isArray(had) ? { ...had } : {};
	delete (all as Record<string, unknown>)[noteId];
	if (folds.length) (all as Record<string, unknown>)[noteId] = folds;
	write(FOLDS, Object.fromEntries(Object.entries(all).slice(-KEEP)));
}

class NoteDevice {
	#reading = $state.raw(strings(read(READING)));
	/** Whether the words are counted under a note. */
	counts = $state(read(COUNT) === true);

	/** Whether a note is open only to read here. */
	reads = (noteId: string) => this.#reading.includes(noteId);

	setReads(noteId: string, on: boolean) {
		// With what other windows have set since this one was opened.
		const rest = strings(read(READING)).filter((id) => id !== noteId);
		this.#reading = (on ? [...rest, noteId] : rest).slice(-KEEP);
		write(READING, this.#reading);
	}

	setCounts(on: boolean) {
		this.counts = on;
		write(COUNT, on);
	}
}

export const noteDevice = new NoteDevice();
