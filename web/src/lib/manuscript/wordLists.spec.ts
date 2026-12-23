import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isList, listsFor, readWords, setWord } from './wordLists';

const kept = new Map<string, string>();
beforeEach(() => {
	kept.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => void kept.set(k, v)
	});
});
afterEach(() => vi.unstubAllGlobals());

describe('the words someone has added', () => {
	it('are their own for every book, or one book’s', () => {
		expect(setWord('mine', 'p1', 'Wendelbo', true)).toBe(true);
		setWord('book', 'p1', 'Tarn', true);
		setWord('book', 'p1', 'Aske', true);
		setWord('book', 'p1', 'Tarn', true);
		expect(listsFor('p1')).toEqual([
			{ id: 'mine', words: ['Wendelbo'] },
			{ id: 'book', words: ['Aske', 'Tarn'] }
		]);
		expect(listsFor('p2')).toEqual([
			{ id: 'mine', words: ['Wendelbo'] },
			{ id: 'book', words: [] }
		]);
		setWord('book', 'p1', 'Tarn', false);
		expect(readWords('book', 'p1')).toEqual(['Aske']);
	});

	it('are none when what is stored is not a list, or storage is blocked', () => {
		kept.set('preston.words', '{"a":1}');
		expect(readWords('mine', 'p1')).toEqual([]);
		kept.set('preston.words', 'not JSON');
		expect(readWords('mine', 'p1')).toEqual([]);
		kept.set('preston.words', '["Tarn",3,null]');
		expect(readWords('mine', 'p1')).toEqual(['Tarn']);
		vi.stubGlobal('localStorage', {
			getItem: () => null,
			setItem: () => {
				throw new Error('Blocked');
			}
		});
		expect(setWord('mine', 'p1', 'Tarn', true)).toBe(false);
	});

	it('are heard of from another tab for this book only', () => {
		expect(isList('preston.words', 'p1')).toBe(true);
		expect(isList('preston.words.p1', 'p1')).toBe(true);
		expect(isList('preston.words.p2', 'p1')).toBe(false);
		expect(isList(null, 'p1')).toBe(false);
	});
});
