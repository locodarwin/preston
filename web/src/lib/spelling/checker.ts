// Decides whether a word found in a text is spelled right: by the dictionary,
// by the person's lists, and by what prose does that dictionaries leave out.
// It needs no browser, so it runs in the worker and in tests alike.

import { lowerCase } from './hunspell/letters.js';
import { Dictionary } from './hunspell/dictionary.js';
import { suggest } from './hunspell/suggest.js';
import { WordLists, type WordList } from './wordLists.js';

export interface CheckerFiles {
	tag: string;
	script: string;
	affixes: Uint8Array;
	words: Uint8Array[];
	common?: string;
}

export interface SuggestLimits {
	most?: number;
	milliseconds?: number;
}

// "XIV", "MCMXCIX": every letter in its order, and at least one.
const ROMAN = /^(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/;
// Capitals this short are taken for initials: "NPC", "TVs".
const INITIALS = /^\p{Lu}{2,4}(?:s|'s)?$/u;
const ORDINAL = /^\d+(?:st|nd|rd|th)$/i;

export class Checker {
	#dictionary: Dictionary;
	#lists = new WordLists();
	#common = new Set<string>();
	#script: RegExp;
	#language: string;
	#english: boolean;

	constructor({ tag, script, affixes, words, common = '' }: CheckerFiles) {
		const [first, ...more] = words;
		this.#dictionary = new Dictionary(affixes, first ?? new Uint8Array());
		// The lists that come beside a dictionary are always UTF-8.
		for (const list of more) this.#dictionary.addList(new TextDecoder().decode(list));
		for (const word of common.split(/\s+/)) if (word) this.#common.add(word);
		this.#script = new RegExp(`\\p{Script=${/^\w+$/.test(script) ? script : 'Latin'}}`, 'u');
		this.#language = tag.split('-')[0].toLowerCase();
		this.#english = this.#language === 'en';
	}

	setLists(lists: readonly WordList[]) {
		this.#lists = new WordLists(lists, this.#language);
	}

	/**
	 * What is wrong with a word, asked about by its key (words.ts): 0 when
	 * nothing is, or a bit for each piece between its hyphens that is.
	 */
	check(key: string): number {
		const { lead, core, trail } = unquote(key);
		if (!this.#script.test(core)) return 0;
		if (this.#right(core, lead, trail)) return 0;
		const parts = core.split('-');
		if (parts.length === 1) return 1;
		let wrong = 0;
		for (let i = 0; i < parts.length; i++) {
			const next = parts[i + 1]?.toLowerCase() ?? '';
			// "Wh-what", "th-that": stammered words begin with a piece of themselves.
			if (next.startsWith(parts[i].toLowerCase())) continue;
			if (!this.#right(parts[i], i === 0 && lead, i === parts.length - 1 ? trail : ''))
				wrong |= 1 << Math.min(i, 30);
		}
		return wrong;
	}

	suggest(key: string, { most = 7, milliseconds = 300 }: SuggestLimits = {}): string[] {
		const { core } = unquote(key);
		// A possessive is corrected as the word it is made from.
		const owned = /^(.{2,})('s)$/i.exec(core);
		const word = owned && !this.#right(owned[1], false, '') ? owned[1] : core;
		const end = word === core ? '' : owned![2];
		const lower = (text: string) => lowerCase(text, this.#language);
		return suggest(this.#dictionary, word, {
			most: most + (end ? 4 : 0),
			until: performance.now() + milliseconds,
			common: (one) => (this.#common.has(one) || this.#common.has(lower(one)) ? 2 : 0),
			names: this.#lists.names
		})
			.filter((one) => !end || !/'/.test(one.slice(-3)))
			.slice(0, most)
			.map((one) => one + end);
	}

	#right(word: string, lead: boolean, trail: string): boolean {
		if (Array.from(word).length < 2) return true;
		if (this.#known(word)) return true;
		if (trail === '.' && this.#dictionary.check(word + '.')) return true;
		if (!lead && trail !== "'") return false;
		// The apostrophe may be a quote, or stand for letters left out.
		const start = lead ? "'" : '';
		const end = trail === "'" ? "'" : '';
		const lower = lowerCase(word, this.#language);
		const open = [word, lower].some(
			(one) =>
				(lead && this.#dictionary.check(start + one)) ||
				(end && this.#dictionary.check(one + end)) ||
				(lead && end && this.#dictionary.check(start + one + end))
		);
		if (open || this.#lists.has(start + word) || this.#lists.has(word + end)) return true;
		if (!this.#english) return false;
		// "Goin'", "nothin'"; "'ouse", "'ello".
		if (end && /in$/i.test(word) && this.#known(lower + 'g')) return true;
		return lead && this.#known('h' + lower);
	}

	#known(word: string): boolean {
		if (this.#lists.has(word)) return true;
		if (/\p{N}/u.test(word)) {
			// "21th" is a mistake; "10am", "1980s" and "mp3" are not words.
			return !(this.#english && ORDINAL.test(word)) || this.#dictionary.check(word.toLowerCase());
		}
		if (this.#dictionary.check(word)) return true;
		if (INITIALS.test(word) || ROMAN.test(word)) return true;
		if (!this.#english) return false;
		// "The captain'd", "who'd've": said of any word, and listed for few.
		const short = /^(.+)'(?:s|d|ll|ve|re)$/i.exec(word);
		return short !== null && this.#known(short[1]);
	}
}

function unquote(key: string): { lead: boolean; core: string; trail: string } {
	const lead = key[0] === "'";
	const trail = /['.]$/.exec(key)?.[0] ?? '';
	return { lead, core: key.slice(lead ? 1 : 0, trail ? -1 : undefined), trail };
}
