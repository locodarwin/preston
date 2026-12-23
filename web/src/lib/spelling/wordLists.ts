// Words that are right because someone says so: a personal list, a series' or
// a book's own names and invented words, the names in its bible, and words
// ignored everywhere. Several lists count at once.

import { capital, caseOf, upperCase } from './hunspell/letters.js';
import { findWords, plainWord } from './words.js';

export interface WordList {
	id: string;
	words: readonly string[];
	// An ignored word is let through as written, and says nothing about its
	// plural. It is not offered as a better spelling either.
	ignored?: boolean;
}

/** The words of an entry: a name of several words is right word by word. */
export function wordsOf(entry: string): string[] {
	const whole = plainWord(entry.trim());
	if (!/\s/.test(whole)) return whole ? [whole] : [];
	return findWords(whole).map((word) => plainWord(whole.slice(word.from, word.to)));
}

export class WordLists {
	#right = new Set<string>();
	#names: string[] = [];
	#ignored = new Set<string>();
	#language: string;

	constructor(lists: readonly WordList[] = [], language = '') {
		this.#language = language;
		const names = new Set<string>();
		for (const list of lists)
			for (const entry of list.words)
				for (const word of wordsOf(entry)) {
					if (list.ignored) this.#addIn(this.#ignored, word);
					else {
						names.add(word);
						this.#addName(word);
					}
				}
		this.#names = [...names];
	}

	/** The words to offer as better spellings. */
	get names(): readonly string[] {
		return this.#names;
	}

	/** Whether a word is on a list, or is the plural or possessive of one that is. */
	has(word: string): boolean {
		if (this.#ignored.has(word) || this.#right.has(word)) return true;
		const owned = /^(.+)'s$/i.exec(word);
		return owned !== null && this.#right.has(owned[1]);
	}

	/**
	 * A word in the cases it may take: "Mara" is never right as "mara", a word
	 * added in small letters may start a sentence, and any may be shouted.
	 */
	#addIn(set: Set<string>, word: string) {
		set.add(word);
		set.add(upperCase(word, this.#language));
		if (caseOf(word, this.#language) === 'none') set.add(capital(word, this.#language));
	}

	#addName(word: string) {
		this.#addIn(this.#right, word);
		if (Array.from(word).length < 2) return;
		const small = caseOf(word, this.#language) === 'none';
		// "The Kellys", but "two scurries".
		if (small && /[^aeiou]y$/.test(word)) this.#addIn(this.#right, word.slice(0, -1) + 'ies');
		else if (/(?:s|x|z|ch|sh)$/i.test(word)) this.#addIn(this.#right, word + 'es');
		else this.#addIn(this.#right, word + 's');
	}
}
