import { getSchema } from '@tiptap/core';
import { expect, it } from 'vitest';
import { commentExtensions, parseComment } from './comments';
import { findWords, linesOf, moved } from './wordsAt';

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

it('keeps to its words when the text around them changes, and not when they do', () => {
	const was = doc('One.\n\nThe cold frame.\n\nLast.');
	const cold = findWords(was, ['cold'])!;
	const after = (md: string) => {
		const now = doc(md);
		const at = moved(was, now, cold);
		return at && now.textBetween(at.from, at.to);
	};
	expect(after('One.\n\nThe cold frame.\n\nLast.')).toBe('cold');
	expect(after('One and two.\n\nThe cold frame.\n\nLast.')).toBe('cold');
	expect(after('The cold frame.\n\nLast.')).toBe('cold');
	expect(after('One.\n\nThe cold frames.\n\nThe end.')).toBe('cold');
	expect(after('One.\n\nA cold frame.\n\nLast.')).toBe('cold');
	expect(after('One.\n\nThe old frame.\n\nLast.')).toBeNull();
	expect(after('One.\n\nLast.')).toBeNull();
});
