// DokuWiki's names for pages and media: how it turns what was typed in a link
// into a page's ID (cleanID), and where a link leads from the page it is on.

// Letters DokuWiki writes as others in a page's name, where taking off the
// accent alone is not what it does (inc/Utf8/tables/loweraccents.php).
const LETTERS: Record<string, string> = {
	ä: 'ae',
	ö: 'oe',
	ü: 'ue',
	ß: 'ss',
	æ: 'ae',
	ø: 'oe',
	œ: 'oe',
	þ: 'th',
	ð: 'dh',
	đ: 'd',
	ł: 'l',
	ħ: 'h',
	ı: 'i',
	ŧ: 't'
};

const unaccent = (s: string) => s.normalize('NFD').replace(/\p{M}+/gu, '');

/**
 * What was typed as a page's name, as DokuWiki names the page: lower case,
 * with _ for spaces and punctuation. `accents` keeps accented letters, for
 * wikis set to keep them.
 */
export function cleanId(raw: string, accents = false): string {
	let id = raw.trim().toLowerCase().normalize('NFC').replace(/;/g, ':').replace(/\//g, '_');
	if (!accents) {
		id = id.replace(/[äöüßæøœþðđłħıŧ]/g, (c) => LETTERS[c]);
		// Only Latin letters lose their accents: elsewhere a mark can be part of the letter.
		id = id.replace(/\p{Script=Latin}\p{M}*/gu, unaccent);
	}
	return id
		.replace(/[^\p{L}\p{N}\p{M}:._-]+/gu, '_')
		.replace(/_+/g, '_')
		.replace(/:+/g, ':')
		.replace(/:[:._-]+/g, ':')
		.replace(/[:._-]+:/g, ':')
		.replace(/^[:._-]+|[:._-]+$/g, '');
}

/** A heading's name in an address, as DokuWiki makes it. */
export const sectionId = (raw: string) =>
	cleanId(raw)
		.replace(/[:.]/g, '')
		.replace(/^[\d_-]+(?=\p{L})/u, '');

export const namespaceOf = (id: string) => id.split(':').slice(0, -1).join(':');
export const lastOf = (id: string) => id.split(':').pop() ?? '';

/**
 * A page's or file's name in a link, made whole from the page the link is on.
 * One that ends in : means a namespace's start page, and keeps its : here.
 */
export function absolute(raw: string, from: string): string {
	let id = raw.trim().replace(/;/g, ':');
	const ns = namespaceOf(from);
	if (id.startsWith('~')) id = `${from}:${id.slice(1)}`;
	else if (id.startsWith('.')) {
		const parts = ns ? ns.split(':') : [];
		// "..:..:page", "..page" and ".:page" are all ways up or beside.
		let rest = id;
		for (;;) {
			const m = /^(\.\.?):?/.exec(rest);
			if (!m) break;
			if (m[1] === '..') parts.pop();
			rest = rest.slice(m[0].length);
		}
		id = [...parts, rest].join(':');
	} else if (id.startsWith(':')) id = id.slice(1);
	else if (!id.includes(':') && ns) id = `${ns}:${id}`;
	return id;
}

/** Finds pages and media of a wiki by what a link says. */
export class WikiIndex {
	private readonly pages = new Map<string, string>();
	constructor(
		paths: Iterable<string>,
		private readonly start = 'start'
	) {
		// By its name as given first, then without accents, so that an accented
		// link finds a page either way.
		const all = [...paths];
		for (const p of all) this.pages.set(p, p);
		for (const p of all)
			for (const k of [cleanId(p, true), cleanId(p)]) if (!this.pages.has(k)) this.pages.set(k, p);
	}

	/** The page's path if there is one under this name. */
	find(id: string): string | null {
		return (
			this.pages.get(id) ?? this.pages.get(cleanId(id, true)) ?? this.pages.get(cleanId(id)) ?? null
		);
	}

	/** A namespace's own page: its start page, one named as it is inside it, or beside it. */
	namespacePage(ns: string): string | null {
		return (
			this.find(ns ? `${ns}:${this.start}` : this.start) ??
			(ns ? (this.find(`${ns}:${lastOf(ns)}`) ?? this.find(ns)) : null)
		);
	}

	/** Where a link to a page leads, and whether anybody has written it. */
	link(raw: string, from: string): { path: string; exists: boolean } | null {
		const id = absolute(raw, from);
		if (!raw.trim()) return { path: from, exists: true };
		if (/:\s*$/.test(id) || id === '') {
			const ns = cleanId(id);
			const path = this.namespacePage(ns);
			return path
				? { path, exists: true }
				: { path: ns ? `${ns}:${this.start}` : this.start, exists: false };
		}
		const path = this.find(id);
		if (path) return { path, exists: true };
		const clean = cleanId(id);
		if (!clean) return null;
		// A link to a namespace's name alone leads to its page, when the name has none.
		const within = this.namespacePage(clean);
		return within ? { path: within, exists: true } : { path: clean, exists: false };
	}
}
