// The dictionaries that come with the app: static/dictionaries/index.json.
// A language is added by putting its files there and naming them in the index.

export interface Language {
	// A BCP 47 tag, such as "en-US".
	tag: string;
	name: string;
	// The script its words are written in, as Unicode names it. Words in any
	// other are left alone.
	script: string;
	// Files, from the folder the index is in: the affixes, the word lists that
	// go with them, the everyday words that rank suggestions, and the license.
	affixes: string;
	words: string[];
	common?: string;
	license: string;
}

export const DICTIONARIES = '/dictionaries/';

// Where English follows American spelling. Elsewhere it is nearer to British.
const AMERICAN = new Set(['', 'US', 'CA', 'PH', 'PR', 'LR']);

/** The dictionary to use for a subnotebook's language, or null when there is none. */
export function languageFor(languages: readonly Language[], tag: string): Language | null {
	const wanted = tag.trim().replaceAll('_', '-').toLowerCase();
	const exact = languages.find((language) => language.tag.toLowerCase() === wanted);
	if (exact) return exact;
	const [base, ...rest] = wanted.split('-');
	if (!base) return null;
	const region = rest.find((part) => /^[a-z]{2}$/.test(part))?.toUpperCase() ?? '';
	if (base === 'en') {
		const near = AMERICAN.has(region) ? 'en-US' : 'en-GB';
		const found = languages.find((language) => language.tag === near);
		if (found) return found;
	}
	return languages.find((language) => language.tag.toLowerCase().split('-')[0] === base) ?? null;
}
