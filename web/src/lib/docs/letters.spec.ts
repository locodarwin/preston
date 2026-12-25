import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { cutIn, cutOf, isHalved, isInside } from './letters';

describe('where a text may be cut', () => {
	it.each([
		['the two halves of an emoji', 'a😀b', [2]],
		['two emoji, not from each other', '😀🌊', [1, 3]],
		['emoji joined to one', '👩‍👧', [1, 2, 3, 4]],
		['an emoji and its skin color', '👋🏽', [1, 2, 3]],
		['a letter and its accent', 'cafe\u0301 a', [4]],
		['nothing in plain words', 'the sea', []]
	])('never parts %s', (_, text, inside) => {
		const all = Array.from({ length: text.length + 1 }, (_, at) => at);
		expect(all.filter((at) => isInside(text, at))).toEqual(inside);
	});
	it('knows what is destroyed by a cut from what is only parted', () => {
		expect([1, 2, 3, 4].filter((at) => isHalved('👩‍👧', at))).toEqual([1, 4]);
	});
	it('goes to the nearest place either way', () => {
		expect([cutOf('a👩‍👧b', 3, -1), cutOf('a👩‍👧b', 3, 1)]).toEqual([1, 6]);
	});
	it('does so in a live text, by the letters’ own numbers', () => {
		const doc = new Y.Doc();
		doc.clientID = 7;
		doc.getText('t').insert(0, 'a😀b');
		const at = (clock: number, by: 1 | -1) => cutIn(doc.store, Y.createID(7, clock), by).clock;
		expect([at(2, -1), at(2, 1), at(3, -1), at(9, 1)]).toEqual([1, 3, 3, 9]);
	});
});
