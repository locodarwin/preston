// Words as search compares them: without regard to case, accents and the many
// ways to write a quote or a dash. The server folds the same way
// (server/internal/find/fold.go), and shared/search-vectors.json holds the two
// to the same answers.
import { tagKey } from '../tags';

// What is left out: the accents of Latin, Greek and Cyrillic letters, the marks
// that Hebrew and Arabic can do without, and what can't be seen. Not the vowel signs
// of Hindi or Thai nor the marks of Japanese, without which it is another word.
const DROPPED =
	// eslint-disable-next-line no-misleading-character-class -- each by itself, wherever it is
	/[\u00ad\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u200b-\u200f\u2060\ufe0e\ufe0f]/gu;

const INSTEAD: Record<string, string> = {
	...{ ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ħ: 'h', ŧ: 't' },
	...{
		'‘': "'",
		'’': "'",
		'‚': "'",
		'‛': "'",
		'′': "'",
		'“': '"',
		'”': '"',
		'„': '"',
		'‟': '"',
		'″': '"'
	},
	...{ '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '―': '-', '−': '-', '…': '...' }
};
const REPLACED = new RegExp(`[${Object.keys(INSTEAD).join('')}]`, 'gu');

// eslint-disable-next-line no-control-regex
const PLAIN = /^[\u0000-\u007f]*$/;

/** A text as it is compared. Its white space stays as it is. */
export function fold(text: string): string {
	if (PLAIN.test(text)) return text.toLowerCase();
	return thin(
		tagKey(text.normalize('NFD').replace(DROPPED, ''))
			.replace(REPLACED, (c) => INSTEAD[c])
			.normalize('NFC')
	);
}

/**
 * The same text in half the memory, where there is nothing in it any more that needs
 * two bytes: the browser only sees that when it makes the text anew.
 */
const thin = (text: string): string =>
	text.length > 200 && PLAIN.test(text) ? (JSON.parse(JSON.stringify(text)) as string) : text;

/** A text folded, with where in it each place of the folded one came from, and its end. */
export function foldPlaces(text: string): { folded: string; from: number[] } {
	if (PLAIN.test(text))
		return {
			folded: text.toLowerCase(),
			from: Array.from({ length: text.length + 1 }, (_, i) => i)
		};
	let folded = '';
	const from: number[] = [];
	// A letter at a time, each with the marks on it.
	for (const m of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
		const some = fold(m[0]);
		for (let i = 0; i < some.length; i++) from.push(m.index);
		folded += some;
	}
	from.push(text.length);
	return { folded, from };
}

const LETTER = /[\p{L}\p{N}\p{M}]/u;

/** Whether a word starts at a place of a folded text: no letter or digit is right before it. */
export function startsWord(text: string, at: number): boolean {
	if (at === 0) return true;
	const c = text.charCodeAt(at - 1);
	if (c < 128) return !((c >= 97 && c <= 122) || (c >= 48 && c <= 57));
	return !LETTER.test((c & 0xfc00) === 0xdc00 ? text.slice(at - 2, at) : text[at - 1]);
}

/** Whether folded words are in a folded text: 2 where one starts with them, 1 only inside another, else 0. */
export function placeIn(text: string, words: string): 0 | 1 | 2 {
	let at = text.indexOf(words);
	if (at < 0) return 0;
	while (at >= 0) {
		if (startsWord(text, at)) return 2;
		at = text.indexOf(words, at + 1);
	}
	return 1;
}
