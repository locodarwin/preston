// What this device remembers of how notes are read on it, for this person alone: which
// headings are folded, which notes are open only to read, whether words are counted, the
// notes open in tabs, for who has them, and the note that is beside another.
// Loaded with a note. Under preston. keys, so signing out forgets it.
const FOLDS = 'preston.notes.folds';
const READING = 'preston.notes.reading';
const COUNT = 'preston.notes.count';
const IN_TABS = 'preston.notes.inTabs';
const TABS = 'preston.notes.tabs';
const BESIDE = 'preston.notes.beside';
/** How many tabs there are at most. */
const MOST_TABS = 12;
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

function readTabs(): Record<string, string[]> {
	const had = read(TABS);
	if (!had || typeof had !== 'object') return {};
	return Object.fromEntries(Object.entries(had).map(([ws, ids]) => [ws, strings(ids)]));
}

function readBeside(): Record<string, string | null | undefined> {
	const had = read(BESIDE);
	if (!had || typeof had !== 'object') return {};
	return Object.fromEntries(
		Object.entries(had).filter(([, id]) => id === null || typeof id === 'string')
	);
}

/** The tabs once a note has one too, or null when it has. The first of too many goes. */
export function withTab(tabs: string[], id: string, from?: string): string[] | null {
	if (tabs.includes(id)) return null;
	const at = from ? tabs.indexOf(from) : -1;
	const now = at < 0 ? [...tabs, id] : tabs.toSpliced(at + 1, 0, id);
	if (now.length > MOST_TABS)
		now.splice(
			now.findIndex((x) => x !== id && x !== from),
			1
		);
	return now;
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

	/** Whether notes open in tabs. Off until it is turned on in Settings. */
	inTabs = $state(read(IN_TABS) === true);
	#tabs = $state.raw(readTabs());

	/** The notes of a notebook that have a tab, in their order. */
	tabs = (ws: string): string[] => this.#tabs[ws] ?? [];

	/** Turned off, nothing of them is left. */
	setInTabs(on: boolean) {
		this.inTabs = on;
		write(IN_TABS, on);
		this.#tabs = {};
		write(TABS, {});
	}

	/** Gives a note a tab, after the one it was opened from. */
	openTab(ws: string, noteId: string, from?: string) {
		const now = withTab(this.tabs(ws), noteId, from);
		if (now) this.#setTabs(ws, now);
	}

	closeTab(ws: string, noteId: string) {
		this.#setTabs(
			ws,
			this.tabs(ws).filter((id) => id !== noteId)
		);
	}

	#beside = $state.raw(readBeside());

	/** The note beside the one that is open: null before one is chosen, undefined with none. */
	beside = (ws: string): string | null | undefined => this.#beside[ws];

	setBeside(ws: string, noteId: string | null | undefined) {
		this.#beside = { ...this.#beside, [ws]: noteId };
		write(BESIDE, this.#beside);
	}

	#setTabs(ws: string, ids: string[]) {
		this.#tabs = { ...this.#tabs, [ws]: ids };
		write(TABS, this.#tabs);
	}
}

export const noteDevice = new NoteDevice();
