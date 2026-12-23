// Links between pages and sections: ordinary Markdown links to an address
// in the app, a page's (pageHref in pages.ts: /pages?page=<id>) or a
// section's, /projects/<id>?section=<id>. server/internal/syncer/links.go reads them
// the same way (LinkTarget).

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The addresses that show a page: the one that finds it, and where it then is. */
const PAGE_PATHS = /^\/(pages$|(projects|series)\/)/;

/** What a link in the app can point at. */
export interface LinkTarget {
	kind: 'page' | 'section';
	id: string;
}

/** A section's address: its project, open at it. */
export const sectionHref = (s: { id: string; projectId: string }) =>
	`/projects/${s.projectId}?section=${s.id}`;

const appOrigin = () =>
	typeof location === 'undefined' ? 'http://preston.invalid' : location.origin;

/**
 * What a link's address points at, or null for an address that is not the
 * app's: a path in it, or a full address of the app's own origin (here).
 * The address is resolved as the browser would follow it, so `//host`,
 * `/\host` and a tab inside, which lead to another site, are not the app's,
 * though shown with a page's or section's title they would look it.
 */
export function linkTarget(href: string, here: string = appOrigin()): LinkTarget | null {
	if (!href.startsWith('/') && !/^https?:/i.test(href)) return null;
	let u: URL;
	try {
		u = new URL(href, `${here}/`);
	} catch {
		return null;
	}
	if (u.origin !== here) return null;
	const page = u.searchParams.get('page');
	if (page && ID.test(page) && PAGE_PATHS.test(u.pathname)) return { kind: 'page', id: page };
	const section = u.searchParams.get('section');
	if (section && ID.test(section)) return { kind: 'section', id: section };
	return null;
}

/** The IDs of the pages and sections a document's Markdown links to. */
export function linksIn(markdown: string): string[] {
	const out = new Set<string>();
	for (const m of markdown.matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
		const t = linkTarget(m[1]);
		if (t) out.add(t.id);
	}
	return [...out];
}
