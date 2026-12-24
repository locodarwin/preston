import { expect, it } from 'vitest';
import { countWords } from './countWords';

it.each([
	['', 0, 0],
	['  \n ', 0, 0],
	['The tide, twice.', 3, 14],
	["Don't re-read 3.14 or 1,000", 5, 23],
	['one\ntwo—three', 3, 12],
	['- * # !', 0, 4],
	['Café au lait', 3, 10],
	['Cafe\u0301', 1, 4],
	['東京 is big', 4, 7],
	['👩‍👧 👍🏽', 0, 3]
])('counts %j', (text, words, letters) => {
	expect(countWords(text)).toEqual({ words, letters });
});
