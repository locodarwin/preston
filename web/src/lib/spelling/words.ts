// Finds the words to check in a paragraph. What prose does to words (quotes
// against them, dashes between them, speech cut off in the middle) is settled
// here, so the dictionary only sees words.

export interface Word {
	from: number;
	to: number;
	// How the word is asked about: composed letters, straight apostrophes and
	// plain hyphens. An apostrophe against either end is kept, since "'tis" and
	// "goin'" need theirs and only the dictionary can tell one from a quote. A
	// period after it is kept too, for abbreviations.
	key: string;
	// Where the pieces between its hyphens are, in the text.
	parts: [number, number][];
}

const APOSTROPHES = "'’ʼ‘ʻ＇";
const HYPHENS = '\\-‐‑';
// Written inside words but not part of their spelling: soft hyphen, zero
// width space, word joiner.
const UNSEEN = '\\u00AD\\u200B\\u2060\\uFEFF';

const LETTERS = `(?:[\\p{L}\\p{M}\\p{N}\\u200C${UNSEEN}]|\\u200D)+`;
const WORD = new RegExp(`${LETTERS}(?:[${APOSTROPHES}·${HYPHENS}]${LETTERS})*`, 'gu');
const LETTER = /\p{L}/u;
const HYPHEN = new RegExp(`[${HYPHENS}]`, 'g');
// Writing with no spaces between words, which the browser knows how to cut.
const UNSPACED =
	/[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

// Not prose: web and mail addresses, handles and tags, file names and paths,
// names from code, and abbreviations with periods inside ("Ph.D.", "a.m.").
const ADDRESS = new RegExp(
	[
		String.raw`[a-z][a-z0-9+.-]{1,15}:\/\/\S+`,
		String.raw`(?:mailto|tel):\S+`,
		String.raw`www\.\S+`,
		String.raw`[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*`,
		String.raw`(?<![\p{L}\p{N}&])[@#][\p{L}\p{N}_-]+`,
		String.raw`(?<![\p{L}\p{N}])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:com|org|net|edu|gov|io|info|biz|dev|app|eu|uk|docx?|odt|rtf|pdf|txt|md|html?|epub|mobi|jpe?g|png|gif|svg|mp3|mp4|zip|exe|csv|xlsx?)(?![\p{L}\p{N}])(?:\/\S*)?`,
		String.raw`(?<!\S)(?:~|\.{1,2})?(?:\/[\p{L}\p{N}._-]+){2,}\/?`,
		String.raw`(?<![\p{L}\p{N}])[a-z]:\\\S+`,
		String.raw`[\p{L}\p{N}]*_[\p{L}\p{N}_]+`,
		String.raw`(?<![\p{L}\p{N}])(?:\p{L}{1,3}\.){2,}`
	].join('|'),
	'giu'
);
const MAYBE_ADDRESS = /[@#_\\/]|\.[\p{L}\p{N}]/u;
// The address patterns look back and ahead, so a run with no end is not given to them.
const LONGEST_ADDRESS = 1000;

const DASH = /^(?:--+|[-‐‑–—―]+)/;
const CLOSING = /^[”"»›’')\]]/;

let segmenter: Intl.Segmenter | null | undefined;
function cutUnspaced(text: string): { segment: string; index: number }[] {
	segmenter ??=
		typeof Intl.Segmenter === 'function'
			? new Intl.Segmenter(undefined, { granularity: 'word' })
			: null;
	return segmenter ? Array.from(segmenter.segment(text)) : [];
}

/** The parts of a text that are not prose, in order. */
function addresses(text: string): [number, number][] {
	if (!MAYBE_ADDRESS.test(text)) return [];
	const found: [number, number][] = [];
	for (const run of text.matchAll(/\S+/g)) {
		if (run[0].length > LONGEST_ADDRESS || !MAYBE_ADDRESS.test(run[0])) continue;
		for (const match of run[0].matchAll(ADDRESS))
			found.push([run.index + match.index, run.index + match.index + match[0].length]);
	}
	return found;
}

/**
 * The words of a paragraph. What is not text (an image, a note's mark, code)
 * is expected as U+FFFC, one for each place it takes, and a line break as \n.
 */
export function findWords(text: string): Word[] {
	const words: Word[] = [];
	const skipped = addresses(text);
	let skip = 0;
	const add = (from: number, to: number) => {
		const raw = text.slice(from, to);
		if (!LETTER.test(raw)) return;
		while (skip < skipped.length && skipped[skip][1] <= from) skip++;
		if (skip < skipped.length && skipped[skip][0] < to) return;
		if (cutOff(text, to)) return;
		const before = from > 0 && APOSTROPHES.includes(text[from - 1]);
		const after = to < text.length && APOSTROPHES.includes(text[to]);
		const stop = !after && text[to] === '.' && text[to + 1] !== '.';
		const parts: [number, number][] = [];
		let start = from;
		for (const hyphen of raw.matchAll(HYPHEN)) {
			parts.push([start, from + hyphen.index]);
			start = from + hyphen.index + 1;
		}
		parts.push([start, to]);
		words.push({
			from,
			to,
			key: (before ? "'" : '') + plainWord(raw) + (after ? "'" : stop ? '.' : ''),
			parts
		});
	};
	for (const match of text.matchAll(WORD)) {
		const from = match.index;
		if (UNSPACED.test(match[0])) {
			for (const { segment, index } of cutUnspaced(match[0]))
				add(from + index, from + index + segment.length);
		} else add(from, from + match[0].length);
	}
	return words;
}

/**
 * Speech cut off in the middle of a word by a dash and the first half
 * of a pair ("pre- and postwar") are not words to correct.
 */
function cutOff(text: string, to: number): boolean {
	const dash = DASH.exec(text.slice(to, to + 8));
	if (!dash) return false;
	const rest = text.slice(to + dash[0].length, to + dash[0].length + 1);
	return (
		rest === '' ||
		CLOSING.test(rest) ||
		(dash[0].length === 1 && /[-‐‑]/.test(dash[0]) && /\s/.test(rest))
	);
}

const UNSEEN_LETTERS = new RegExp(`[${UNSEEN}]`, 'g');
const ANY_APOSTROPHE = new RegExp(`[${APOSTROPHES}]`, 'g');

/** One way of writing each word, however its apostrophes and accents were typed. */
export function plainWord(text: string): string {
	// Almost every word is plain already.
	if (/^[A-Za-z]*$/.test(text)) return text;
	return text
		.normalize('NFC')
		.replace(UNSEEN_LETTERS, '')
		.replace(ANY_APOSTROPHE, "'")
		.replace(HYPHEN, '-');
}
