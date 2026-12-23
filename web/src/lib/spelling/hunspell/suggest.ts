// Finds better spellings for a word that is not in the dictionary. Every
// candidate, however it was found, gets a cost for how far it is from what was
// written and how rare it is, and the cheapest come first.

import { convert } from './affixes.js';
import type { Dictionary } from './dictionary.js';
import { capital, caseOf, lowerCase, upperCase } from './letters.js';

export interface SuggestOptions {
	// The most to give back.
	most?: number;
	// When to stop looking (performance.now) and give what has been found.
	until?: number;
	// How common a word is: 2 for everyday words, 1 for known ones, 0 for the rest.
	common?: (word: string) => number;
	// Words from the person's own lists, offered before the dictionary's.
	names?: Iterable<string>;
}

// Costs, in edits of one letter.
const SAME_SOUND = 0.6;
const TWO_WORDS = 1.3;
const OWN_WORD = 0.35;
const COMMON = [0, 0.12, 0.3];
// How many stems are looked at closely once the whole list has been skimmed.
const CLOSE_STEMS = 120;

export function suggest(
	dictionary: Dictionary,
	word: string,
	{ most = 7, until = Infinity, common = () => 0, names = [] }: SuggestOptions = {}
): string[] {
	const { affixes } = dictionary;
	const { language } = affixes;
	const text = convert(word, affixes.input);
	const written = caseOf(text, language);
	// A capital at the start is where the word stands, not how it is spelled.
	const plain = written === 'none' || written === 'mixed' ? text : lowerCase(text, language);
	const distance = distanceFrom(plain, affixes.keyboard);
	const asWritten = distanceFrom(text, affixes.keyboard);
	const late = () => performance.now() > until;

	const found = new Map<string, number>();
	const offer = (candidate: string, cost: number) => {
		const known = found.get(candidate);
		if (known === undefined || cost < known) found.set(candidate, cost);
	};
	// Which case a candidate is right in: "london" is only right as "London".
	const known = (candidate: string): string | null => {
		if (dictionary.check(candidate, true)) return candidate;
		const upper = capital(candidate, language);
		return upper !== candidate && dictionary.check(upper, true) ? upper : null;
	};
	const cost = (candidate: string) =>
		distance(lowerCase(candidate, language)) - COMMON[common(candidate)];
	const consider = (candidate: string, atMost = Infinity) => {
		if (!candidate || candidate === text) return;
		const right = known(candidate);
		if (right) offer(right, Math.min(cost(right), atMost - COMMON[common(right)]));
	};

	for (const name of names) {
		const near = Math.min(asWritten(name), distance(lowerCase(name, language)) + 0.1);
		if (near <= Math.max(1, Math.min(2.2, name.length / 3))) offer(name, near - OWN_WORD);
	}

	// Its case alone: "NEw", "london", "nasa".
	const shouted = upperCase(text, language);
	for (const other of [lowerCase(text, language), capital(plain, language), shouted])
		if (other !== text && dictionary.check(other, true)) {
			offer(other, 0.1);
			break;
		}

	// The mistakes the dictionary's makers know people make.
	for (const { from, to, atStart, atEnd } of affixes.replacements) {
		for (let at = plain.indexOf(from); at >= 0; at = plain.indexOf(from, at + 1)) {
			if ((atStart && at > 0) || (atEnd && at + from.length < plain.length)) continue;
			const other = plain.slice(0, at) + to + plain.slice(at + from.length);
			if (!other.includes(' ')) consider(other, SAME_SOUND);
			else if (other.split(' ').every((part) => part && dictionary.check(part, true)))
				offer(other, SAME_SOUND);
		}
	}
	for (const group of affixes.related)
		for (const from of group)
			for (let at = plain.indexOf(from); at >= 0; at = plain.indexOf(from, at + 1))
				for (const to of group)
					if (to !== from)
						consider(plain.slice(0, at) + to + plain.slice(at + from.length), SAME_SOUND);

	for (const other of oneEdit(plain, alphabetOf(dictionary))) {
		if (late()) break;
		consider(other);
	}

	if (!affixes.noSplitSuggestions || plain.length < 24)
		for (let at = 1; at < plain.length && !late(); at++) {
			const [left, right] = [plain.slice(0, at), plain.slice(at)];
			// Two scraps the list happens to hold are not what anyone meant.
			if ((left.length < 3 && !common(left)) || (right.length < 3 && !common(right))) continue;
			if (!dictionary.check(left, true) || !dictionary.check(right, true)) continue;
			const both = (COMMON[common(left)] + COMMON[common(right)]) / 2;
			offer(`${left} ${right}`, TWO_WORDS - both);
		}

	// Further away: the words that share the most with this one.
	if (plain.length > 2 && !late()) {
		const limit = Math.min(3.2, 1.2 + plain.length / 5);
		for (const candidate of alike(dictionary, plain, late)) {
			const far = distance(lowerCase(candidate, language));
			if (far <= limit && dictionary.check(candidate, true))
				offer(candidate, far - COMMON[common(candidate)]);
		}
	}

	const ranked = [...found].sort((a, b) => a[1] - b[1]);
	const best = ranked[0]?.[1] ?? 0;
	const out = new Set<string>();
	for (const [candidate, price] of ranked) {
		if (out.size >= most || price > best + 1.6) break;
		// A mixed case the list gives, as in "iPhone", stays as it is.
		const kept = caseOf(candidate, language) === 'mixed' && written !== 'all';
		const cased = kept ? candidate : dictionary.inCase(candidate, written);
		const shown = convert(cased, affixes.output);
		if (shown !== word) out.add(shown);
	}
	return [...out];
}

const alphabets = new WeakMap<Dictionary, string[]>();

/** The letters words are made of: the dictionary's own list, or those of its words. */
function alphabetOf(dictionary: Dictionary): string[] {
	let letters = alphabets.get(dictionary);
	if (!letters) {
		let from = dictionary.affixes.try;
		if (!from)
			for (const word of dictionary.words.keys()) if ((from += word).length > 50_000) break;
		letters = [...new Set(from.toLowerCase())].filter((one) => /[\p{L}\p{M}'-]/u.test(one));
		alphabets.set(dictionary, letters);
	}
	return letters;
}

/** Every string one mistake away: a letter too many, too few, wrong or out of place. */
function* oneEdit(word: string, alphabet: string[]): Generator<string> {
	const letters = Array.from(word);
	const text = (from: number, to?: number) => letters.slice(from, to).join('');
	for (let at = 0; at < letters.length - 1; at++)
		yield text(0, at) + letters[at + 1] + letters[at] + text(at + 2);
	for (let at = 0; at < letters.length; at++) yield text(0, at) + text(at + 1);
	for (let at = 0; at <= letters.length; at++)
		for (const letter of alphabet) yield text(0, at) + letter + text(at);
	for (let at = 0; at < letters.length; at++)
		for (const letter of alphabet)
			if (letter !== letters[at]) yield text(0, at) + letter + text(at + 1);
}

/** Skims the whole list for stems like the word, then gives the words they make. */
function* alike(dictionary: Dictionary, word: string, late: () => boolean): Generator<string> {
	const pairs = new Set<number>();
	const letters = new Set<number>();
	for (let i = 0; i < word.length; i++) {
		letters.add(word.charCodeAt(i));
		if (i > 0) pairs.add(word.charCodeAt(i - 1) * 65536 + word.charCodeAt(i));
	}
	const likeness = (stem: string) => {
		let score = stem[0] === word[0] || stem[0].toLowerCase() === word[0] ? 1.5 : 0;
		let last = 0;
		for (let i = 0; i < stem.length; i++) {
			const code = stem.charCodeAt(i);
			if (letters.has(code)) score += 0.5;
			if (i > 0 && pairs.has(last * 65536 + code)) score += 1;
			last = code;
		}
		// A stem is often shorter than the word it stands behind; much longer never fits.
		const longer = stem.length - word.length;
		return score - (longer > 0 ? longer * 0.8 : -longer * 0.35);
	};
	let near: [number, string][] = [];
	let floor = 0;
	let seen = 0;
	for (const stem of dictionary.words.keys()) {
		if ((++seen & 4095) === 0 && late()) break;
		if (!stem || stem.length > word.length + 3) continue;
		const score = likeness(stem);
		if (score <= floor) continue;
		near.push([score, stem]);
		if (near.length >= CLOSE_STEMS * 4) {
			near.sort((a, b) => b[0] - a[0]);
			near = near.slice(0, CLOSE_STEMS);
			floor = near[CLOSE_STEMS - 1][0];
		}
	}
	near.sort((a, b) => b[0] - a[0]);
	for (const [, stem] of near.slice(0, CLOSE_STEMS)) {
		if (late()) return;
		const flags = dictionary.words.get(stem)!;
		for (const set of Array.isArray(flags) ? flags : [flags as ReadonlySet<number>])
			for (const made of dictionary.grow(stem, set))
				if (Math.abs(made.length - word.length) < 4) yield made;
	}
}

const bare = (letter: string) => letter.normalize('NFD')[0];
const VOWELS = new Set('aeiouy');

/** Measures how far words are from one, by the mistakes that lie between them. */
function distanceFrom(word: string, keyboard: string[]): (other: string) => number {
	const near = new Set<string>();
	for (const row of keyboard)
		for (let i = 1; i < row.length; i++) near.add(row[i - 1] + row[i]).add(row[i] + row[i - 1]);
	const from = Array.from(word);
	const swap = (a: string, b: string) => {
		if (a === b) return 0;
		if (bare(a) === bare(b)) return 0.25;
		if (VOWELS.has(a) && VOWELS.has(b)) return 0.8;
		return near.has(a + b) ? 0.85 : 1;
	};
	// A letter too many or too few: less of a mistake when it doubles its neighbor.
	const extra = (letters: string[], at: number) => {
		if (letters[at] === letters[at - 1] || letters[at] === letters[at + 1]) return 0.6;
		return letters[at] === "'" ? 0.5 : letters[at] === 'e' ? 0.85 : 0.95;
	};
	const rows = [new Float64Array(0), new Float64Array(0), new Float64Array(0)];
	return (other) => {
		const to = Array.from(other);
		const size = to.length + 1;
		if (rows[0].length < size) for (let i = 0; i < 3; i++) rows[i] = new Float64Array(size + 16);
		let [before, last, row] = rows;
		last[0] = 0;
		for (let j = 1; j < size; j++) last[j] = last[j - 1] + extra(to, j - 1);
		for (let i = 1; i <= from.length; i++) {
			row[0] = last[0] + extra(from, i - 1);
			for (let j = 1; j < size; j++) {
				let best = last[j - 1] + swap(from[i - 1], to[j - 1]);
				best = Math.min(best, last[j] + extra(from, i - 1), row[j - 1] + extra(to, j - 1));
				if (i > 1 && j > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1])
					best = Math.min(best, before[j - 2] + 0.7);
				row[j] = best;
			}
			[before, last, row] = [last, row, before];
		}
		// People seldom get the first letter wrong.
		const start = from[0] && to[0] && bare(from[0]) !== bare(to[0]) && from[0] !== to[1] ? 0.4 : 0;
		return last[to.length] + start;
	};
}
