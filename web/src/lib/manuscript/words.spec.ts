import { describe, expect, it } from 'vitest';
import { countWords as byMarkdown } from '../book/words';
import { random } from './sample';
import { countWords } from './words';

describe('countWords', () => {
	it.each([
		['', 0],
		['  \n ', 0],
		["don't stop", 2],
		['well-known 3.5 a/b', 3],
		['one—two', 2],
		['… — !', 0],
		['Ça va, élève?', 3]
	])('counts %j', (text, want) => expect(countWords(text)).toBe(want));

	it('counts as the rest of the app does', () => {
		const r = random(4);
		const bits = ['a', 'é', '7', ' ', "'", '’', '-', '.', ',', '—', '“', '\n', '&', 'ß'];
		for (let i = 0; i < 400; i++) {
			let text = '';
			for (let k = 0; k < 24; k++) text += bits[Math.floor(r() * bits.length)];
			expect([text, countWords(text)]).toEqual([text, byMarkdown(text)]);
		}
	});
});
