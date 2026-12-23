// A bible's pages as lists: the tree with what is folded away left out, and
// what a search finds. Pure, and quick enough for the several hundred pages of
// a long series: 2,000 are tried in pageList.spec.ts.
import { pageTitle } from '../../pages';
import { score } from '../../search';
import type { Page } from '../../sync/entities';

/** How deep pages nest, as the server holds them to. */
const MAX_DEPTH = 64;

export interface TreeItem {
	page: Page;
	/** 0 at the top. */
	depth: number;
	/** The page it is shown under, or null at the top. */
	parent: string | null;
	/** How many pages are right under it, and at every depth. */
	kids: number;
	under: number;
	/** Its place among its siblings, from 1, and how many there are. */
	place: number;
	of: number;
}

/** Each page's subpages, in order; the top's under null. A page whose parent is not here is at the top. */
export function childrenOf(pages: Page[]): Map<string | null, Page[]> {
	const ids = new Set(pages.map((p) => p.id));
	const out = new Map<string | null, Page[]>();
	for (const p of pages) {
		const parent = p.parentId !== null && ids.has(p.parentId) ? p.parentId : null;
		const list = out.get(parent);
		if (list) list.push(p);
		else out.set(parent, [p]);
	}
	return out;
}

/** The pages shown, from top to bottom: what is under one that is not open is left out. */
export function treeItems(pages: Page[], isOpen: (id: string) => boolean): TreeItem[] {
	const children = childrenOf(pages);
	const seen = new Set<string>();
	const out: TreeItem[] = [];
	const walk = (page: Page, depth: number, parent: string | null, place: number, of: number) => {
		seen.add(page.id);
		const kids = depth < MAX_DEPTH ? (children.get(page.id) ?? []) : [];
		const item: TreeItem = { page, depth, parent, kids: kids.length, under: 0, place, of };
		const at = out.push(item);
		for (const [i, k] of kids.entries())
			if (!seen.has(k.id)) item.under += 1 + walk(k, depth + 1, page.id, i + 1, kids.length);
		if (!isOpen(page.id)) out.length = at;
		return item.under;
	};
	const tops = children.get(null) ?? [];
	for (const [i, p] of tops.entries()) walk(p, 0, null, i + 1, tops.length);
	// Two devices can each move one of a pair under the other: neither is
	// under the top until the server has refused one, and both show there.
	if (seen.size < pages.length)
		for (const p of pages) if (!seen.has(p.id)) walk(p, 0, null, tops.length, tops.length);
	return out;
}

/** The pages above one, from the top down. */
export function above(byId: Map<string, Page>, page: Page): Page[] {
	const out: Page[] = [];
	for (let at = byId.get(page.parentId ?? ''); at && out.length < MAX_DEPTH;) {
		if (at.id === page.id || out.includes(at)) break;
		out.unshift(at);
		at = byId.get(at.parentId ?? '');
	}
	return out;
}

export interface FoundPage {
	page: Page;
	/** How well it matched, as search.ts scores: 100 for its whole title. */
	s: number;
	/** Some of its text around the words, when only its text has them. */
	text?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Some text around a match, on one line, without Markdown's marks. */
function around(body: string, at: number): string {
	const from = Math.max(0, at - 30);
	const some = body
		.slice(from, at + 90)
		.replace(/\]\([^)]*\)?/g, '')
		.replace(/[#*_`>[\]|]+/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	return (from ? '…' : '') + some + (at + 90 < body.length ? '…' : '');
}

/** What a search finds, best first: titles, then other names, then text. */
export function findPages(pages: Page[], words: string, most = 50): FoundPage[] {
	const q = words.trim().toLowerCase();
	if (!q) return [];
	const named: { page: Page; s: number }[] = [];
	const rest: Page[] = [];
	for (const page of pages) {
		let s = score(pageTitle(page), q);
		for (const name of page.aliases) s = Math.max(s, score(name, q) * 0.95);
		if (s) named.push({ page, s });
		else rest.push(page);
	}
	named.sort((a, b) => b.s - a.s || pageTitle(a.page).localeCompare(pageTitle(b.page)));
	const out: FoundPage[] = named.slice(0, most);
	const inText = new RegExp(escape(q), 'i');
	for (const page of rest) {
		if (out.length >= most) break;
		const at = page.body.search(inText);
		if (at >= 0) out.push({ page, s: 30, text: around(page.body, at) });
	}
	return out;
}
