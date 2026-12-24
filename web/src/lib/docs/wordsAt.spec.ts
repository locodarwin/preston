import { getSchema } from '@tiptap/core';
import { expect, it } from 'vitest';
import { commentExtensions, parseComment } from './comments';
import { findWords, linesOf } from './wordsAt';

const schema = getSchema(commentExtensions());
const doc = (md: string) => schema.nodeFromJSON(parseComment(md));
const at = (md: string, words: string[]) => {
	const d = doc(md);
	const found = findWords(d, words);
	return found && d.textBetween(found.from, found.to);
};

it('reads a document as lines, each character with its place', () => {
	const d = doc('# One\n\nTwo **bold**  words\n\n- a\n- b\n\n```\nx\ny\n```');
	expect(linesOf(d).map((l) => l.text)).toEqual(['One', 'Two bold words', 'a', 'b', 'x', 'y']);
	for (const { text, at } of linesOf(d)) {
		expect(at).toHaveLength(text.length + 1);
		[...text].forEach((c, i) => expect(d.textBetween(at[i]!, at[i]! + 1)).toBe(c));
	}
});

it('goes to the line with the most of the words, over bold and accents', () => {
	expect(at('A cold day.\n\nMend the **co**ld frame.', ['cold', 'frame'])).toBe('cold');
	expect(at('Le Café.', ['cafe'])).toBe('Café');
	expect(at('Scold him.\n\nNothing.\n\nCold.', ['cold'])).toBe('cold');
	expect(at('Nothing.', ['cold'])).toBeNull();
	expect(at('', ['cold'])).toBeNull();
	expect(at('Anything.', [])).toBeNull();
});
