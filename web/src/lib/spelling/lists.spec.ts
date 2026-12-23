import { describe, expect, it } from 'vitest';
import type { DictionaryWord } from '../sync/entities';
import { listsFor } from './lists';

const word = (word: string, of: Partial<DictionaryWord> = {}): DictionaryWord => ({
	id: word,
	userId: null,
	subnotebookId: null,
	word,
	ignored: false,
	...of
});

describe('listsFor', () => {
	const words = [
		word('Zephyrine', { userId: 'me' }),
		word('Quillfeather', { userId: 'someone' }),
		word('gardenia', { subnotebookId: 'garden' }),
		word('mortise', { subnotebookId: 'workshop' }),
		word('Rivera'),
		word('teh', { userId: 'me', ignored: true })
	];

	it('takes the words of the person, the subnotebook and the notebook', () => {
		expect(listsFor(words, 'me', 'garden')).toEqual([
			{ id: 'mine', words: ['Zephyrine'], ignored: false },
			{ id: 'subnotebook', words: ['gardenia'], ignored: false },
			{ id: 'notebook', words: ['Rivera'], ignored: false },
			{ id: 'mine-ignored', words: ['teh'], ignored: true }
		]);
	});

	it('takes no subnotebook’s words in Unfiled', () => {
		expect(listsFor(words, 'me', null).flatMap((l) => l.words)).toEqual([
			'Zephyrine',
			'Rivera',
			'teh'
		]);
	});

	it('gives the same lists however the rows are ordered', () => {
		const b = [word('Beatrix'), word('Aurelio')];
		expect(listsFor(b, 'me', null)).toEqual(listsFor([...b].reverse(), 'me', null));
	});
});
