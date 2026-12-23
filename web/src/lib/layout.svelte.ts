// How the desktop layout is arranged on this device: whether the sidebar
// is collapsed, and how wide it, the list of notes and the note are. Remembered per device,
// not synced: a laptop and a wide monitor want different widths.

export const SIDEBAR = { min: 180, max: 420, initial: 248 };
export const WIKI_TREE = { min: 160, max: 480, initial: 240 };
// The widest is whatever the screen has; PageView.svelte stops at the space there is.
export const WIKI_PAGE = { min: 420, max: 3840, initial: 760 };
// The panel beside the page shows only when at least this much is left over.
export const WIKI_SIDE_MIN = 200;

const KEYS = {
	collapsed: 'preston.sidebar.collapsed',
	sidebar: 'preston.sidebar.width',
	folded: 'preston.sidebar.folded',
	wikiTree: 'preston.wiki.treeWidth',
	wikiPage: 'preston.wiki.pageWidth',
	wikiSide: 'preston.wiki.side',
	wikiSideOpen: 'preston.wiki.sideOpen'
};

/** A width kept between its limits, whole pixels. */
export function clampWidth(v: number, limits: { min: number; max: number }): number {
	return Math.round(Math.min(limits.max, Math.max(limits.min, v)));
}

/** What the panel beside a page shows. */
export type WikiSide = 'contents' | 'pages' | 'comments';

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function readWikiSide(): WikiSide {
	const side = read(KEYS.wikiSide);
	return side === 'pages' || side === 'comments' ? side : 'contents';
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
	wikiTreeWidth = $state(width(KEYS.wikiTree, WIKI_TREE));
	wikiPageWidth = $state(width(KEYS.wikiPage, WIKI_PAGE));
	/** What the panel beside a page shows. */
	wikiSide = $state<WikiSide>(readWikiSide());
	wikiSideOpen = $state(read(KEYS.wikiSideOpen) !== 'closed');

	toggleSidebar() {
		this.collapsed = !this.collapsed;
		write(KEYS.collapsed, this.collapsed ? '1' : '0');
	}

	setSidebarWidth(px: number) {
		this.sidebarWidth = clampWidth(px, SIDEBAR);
		write(KEYS.sidebar, String(this.sidebarWidth));
	}

	setWikiTreeWidth(px: number) {
		this.wikiTreeWidth = clampWidth(px, WIKI_TREE);
		write(KEYS.wikiTree, String(this.wikiTreeWidth));
	}

	setWikiPageWidth(px: number) {
		this.wikiPageWidth = clampWidth(px, WIKI_PAGE);
		write(KEYS.wikiPage, String(this.wikiPageWidth));
	}

	setWikiSide(side: WikiSide) {
		this.wikiSide = side;
		write(KEYS.wikiSide, side);
	}

	setWikiSideOpen(open: boolean) {
		this.wikiSideOpen = open;
		write(KEYS.wikiSideOpen, open ? 'open' : 'closed');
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
		this.#folded = open ? this.#folded.filter((s) => s !== id) : [...this.#folded, id];
		write(KEYS.folded, JSON.stringify(this.#folded));
	}
}

export const layout = new Layout();
