// How the desktop layout is arranged on this device: whether the sidebar
// is collapsed, how wide it, a project's contents and the wiki's parts are,
// and whether the library shows covers or a list. Remembered per device,
// not synced: a laptop and a wide monitor want different widths.

export const SIDEBAR = { min: 180, max: 420, initial: 248 };
/** A project's parts, chapters and scenes, beside the page. */
export const CONTENTS = { min: 200, max: 480, initial: 280 };
/** What is known of the section being written in, on the page's other side. */
export const DETAILS = { min: 220, max: 480, initial: 280 };
export const WIKI_TREE = { min: 160, max: 480, initial: 240 };
// The widest is whatever the screen has; Wiki.svelte stops at the space there is.
export const WIKI_PAGE = { min: 420, max: 3840, initial: 760 };
// The panel beside the page shows only when at least this much is left over.
export const WIKI_SIDE_MIN = 200;

const KEYS = {
	collapsed: 'preston.sidebar.collapsed',
	sidebar: 'preston.sidebar.width',
	contents: 'preston.contents.width',
	contentsOpen: 'preston.contents.open',
	details: 'preston.details.width',
	detailsOpen: 'preston.details.open',
	libraryView: 'preston.library.view',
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

/** What the panel beside a wiki page shows. */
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
	contentsWidth = $state(width(KEYS.contents, CONTENTS));
	contentsOpen = $state(read(KEYS.contentsOpen) !== 'closed');
	detailsWidth = $state(width(KEYS.details, DETAILS));
	/** Until the person says, open only where it leaves the text room. */
	detailsOpen = $state(
		read(KEYS.detailsOpen) === null
			? typeof matchMedia === 'function' && matchMedia('(min-width: 1400px)').matches
			: read(KEYS.detailsOpen) !== 'closed'
	);
	/** The library's projects as covers, or as a list. */
	libraryView = $state<'covers' | 'list'>(read(KEYS.libraryView) === 'list' ? 'list' : 'covers');
	#folded = $state.raw(foldedLists());
	wikiTreeWidth = $state(width(KEYS.wikiTree, WIKI_TREE));
	wikiPageWidth = $state(width(KEYS.wikiPage, WIKI_PAGE));
	/** What the panel beside a wiki page shows. */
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

	setContentsWidth(px: number) {
		this.contentsWidth = clampWidth(px, CONTENTS);
		write(KEYS.contents, String(this.contentsWidth));
	}

	setContentsOpen(open: boolean) {
		this.contentsOpen = open;
		write(KEYS.contentsOpen, open ? 'open' : 'closed');
	}

	setDetailsWidth(px: number) {
		this.detailsWidth = clampWidth(px, DETAILS);
		write(KEYS.details, String(this.detailsWidth));
	}

	setDetailsOpen(open: boolean) {
		this.detailsOpen = open;
		write(KEYS.detailsOpen, open ? 'open' : 'closed');
	}

	setLibraryView(view: 'covers' | 'list') {
		this.libraryView = view;
		write(KEYS.libraryView, view);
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
