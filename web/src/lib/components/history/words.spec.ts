import { describe, expect, it } from 'vitest';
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
});
