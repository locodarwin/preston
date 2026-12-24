// How many words and letters a text has.

// Where words are not parted by spaces, each letter counts as a word, as other apps have it.
const ALONE = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]`;
const WORDS = new RegExp(
	String.raw`${ALONE}|(?:(?!${ALONE})[\p{L}\p{N}\p{M}])+(?:['’.,_\-‑](?:(?!${ALONE})[\p{L}\p{N}\p{M}])+)*`,
	'gu'
);
/** What takes no room of its own: a space, an accent on another letter, what joins or colors an emoji. */
const NOT_LETTERS = /[\s\p{M}\p{Cf}\p{Emoji_Modifier}\ufffc]/gu;

export interface Count {
	words: number;
	/** Letters, digits and signs, without the spaces. */
	letters: number;
}

export function countWords(text: string): Count {
	let words = 0;
	for (const found of text.matchAll(WORDS)) words += found ? 1 : 0;
	let letters = 0;
	for (const letter of text.replace(NOT_LETTERS, '')) letters += letter ? 1 : 0;
	return { words, letters };
}
