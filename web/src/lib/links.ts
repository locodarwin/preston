// Links between notes: ordinary Markdown links to an address in the app that
// names one (noteHref in notes.ts: /notes?note=<id>). The server reads them the
// same way (LinkTarget in server/internal/syncer/links.go).

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a link in the app can point at. */
export interface LinkTarget {
	kind: 'note';
	id: string;
}

const appOrigin = () =>
	typeof location === 'undefined' ? 'http://preston.invalid' : location.origin;

/**
 * What a link's address points at, or null for an address that is not the
 * app's: a path in it, or a full address of the app's own origin (here).
 * The address is resolved as the browser would follow it, so `//host`,
 * `/\host` and a tab inside, which lead to another site, are not the app's,
 * though shown with a note's name they would look it.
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
	const note = u.searchParams.get('note');
	return note && ID.test(note) ? { kind: 'note', id: note } : null;
}

/** The IDs of the notes a document's Markdown links to. */
export function linksIn(markdown: string): string[] {
	const out = new Set<string>();
	for (const m of markdown.matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
		const t = linkTarget(m[1]);
		if (t) out.add(t.id);
	}
	return [...out];
}

/** The IDs of the files, and of the versions of files, that a text has the address of. */
export function filesIn(text: string): Set<string> {
	const found = text.matchAll(/(?:[?&](?:amp;)?file=|\/file-versions\/)([0-9a-f-]{36})/gi);
	return new Set(Array.from(found, (m) => m[1]!.toLowerCase()));
}
