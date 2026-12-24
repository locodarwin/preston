// How the desktop layout is arranged on this device: whether the sidebar
// is collapsed, and how wide it, the list of notes and the note are. Remembered per device,
// not synced: a laptop and a wide monitor want different widths.

export const SIDEBAR = { min: 180, max: 420, initial: 248 };
export const NOTE_TREE = { min: 160, max: 480, initial: 240 };
// The widest is whatever the screen has; NoteView.svelte stops at the space there is.
export const NOTE_WIDTH = { min: 420, max: 3840, initial: 760 };
// The panel beside the note shows only when at least this much is left over.
export const NOTE_SIDE_MIN = 200;
// Two notes side by side have at least this much each.
export const BESIDE_MIN = 380;

const KEYS = {
	collapsed: 'preston.sidebar.collapsed',
	sidebar: 'preston.sidebar.width',
	folded: 'preston.sidebar.folded',
	noteTree: 'preston.note.treeWidth',
	noteWidth: 'preston.note.width',
	noteSide: 'preston.note.side',
	noteSideOpen: 'preston.note.sideOpen'
};

/** A width kept between its limits, whole pixels. */
export function clampWidth(v: number, limits: { min: number; max: number }): number {
	return Math.round(Math.min(limits.max, Math.max(limits.min, v)));
}

/** What the panel beside a note shows. */
export type NoteSide = 'contents' | 'notes' | 'comments';

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function readNoteSide(): NoteSide {
	const side = read(KEYS.noteSide);
	return side === 'notes' || side === 'comments' ? side : 'contents';
}

function write(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// remembered for this visit only
	}
}

function width(key: string, limits: { min: number; max: number; initial: number }): number {
	const n = Number(read(key));
	return read(key) !== null && Number.isFinite(n) ? clampWidth(n, limits) : limits.initial;
}

function foldedLists(): string[] {
	try {
		const v = JSON.parse(read(KEYS.folded) ?? 'null');
		if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v;
	} catch {
		// nothing usable: all open
	}
	return [];
}

class Layout {
	collapsed = $state(read(KEYS.collapsed) === '1');
	sidebarWidth = $state(width(KEYS.sidebar, SIDEBAR));
	#folded = $state.raw(foldedLists());
	noteTreeWidth = $state(width(KEYS.noteTree, NOTE_TREE));
	noteWidth = $state(width(KEYS.noteWidth, NOTE_WIDTH));
	/** What the panel beside a note shows. */
	noteSide = $state<NoteSide>(readNoteSide());
	noteSideOpen = $state(read(KEYS.noteSideOpen) !== 'closed');

	toggleSidebar() {
		this.collapsed = !this.collapsed;
		write(KEYS.collapsed, this.collapsed ? '1' : '0');
	}

	setSidebarWidth(px: number) {
		this.sidebarWidth = clampWidth(px, SIDEBAR);
		write(KEYS.sidebar, String(this.sidebarWidth));
	}

	setNoteTreeWidth(px: number) {
		this.noteTreeWidth = clampWidth(px, NOTE_TREE);
		write(KEYS.noteTree, String(this.noteTreeWidth));
	}

	setNoteWidth(px: number) {
		this.noteWidth = clampWidth(px, NOTE_WIDTH);
		write(KEYS.noteWidth, String(this.noteWidth));
	}

	setNoteSide(side: NoteSide) {
		this.noteSide = side;
		write(KEYS.noteSide, side);
	}

	setNoteSideOpen(open: boolean) {
		this.noteSideOpen = open;
		write(KEYS.noteSideOpen, open ? 'open' : 'closed');
	}

	/**
	 * Whether a list in the sidebar shows. A collapsed sidebar has no heading to open
	 * one with, so its lists always show.
	 */
	sidebarListOpen(id: string): boolean {
		return this.collapsed || !this.#folded.includes(id);
	}

	setSidebarList(id: string, open: boolean) {
		if (open !== this.#folded.includes(id)) return;
		const change = (all: string[]) => {
			const rest = all.filter((s) => s !== id);
			return open ? rest : [...rest, id];
		};
		this.#folded = change(this.#folded);
		// With what other windows folded since this one was opened.
		write(KEYS.folded, JSON.stringify(change(foldedLists())));
	}
}

export const layout = new Layout();
