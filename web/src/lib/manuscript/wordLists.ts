// The words someone has said are right: their own, for every book, and one
// book's names and inventions. Kept on this device for now, among what
// signing out deletes.
import type { WordList } from '../spelling';

type Which = 'mine' | 'book';
const key = (which: Which, projectId: string) =>
	which === 'mine' ? 'preston.words' : `preston.words.${projectId}`;

export function readWords(which: Which, projectId: string): string[] {
	try {
		const all: unknown = JSON.parse(localStorage.getItem(key(which, projectId)) ?? '[]');
		return Array.isArray(all) ? all.filter((w) => typeof w === 'string') : [];
	} catch {
		return [];
	}
}

/** Adds a word to a list, or takes it off again. False when it could not be kept. */
export function setWord(which: Which, projectId: string, word: string, on: boolean): boolean {
	const all = new Set(readWords(which, projectId));
	if (on) all.add(word);
	else all.delete(word);
	try {
		localStorage.setItem(key(which, projectId), JSON.stringify([...all].sort()));
		return true;
	} catch {
		return false;
	}
}

export const listsFor = (projectId: string): WordList[] => [
	{ id: 'mine', words: readWords('mine', projectId) },
	{ id: 'book', words: readWords('book', projectId) }
];

/** Whether a storage event is about one of a book's lists: another tab changed it. */
export const isList = (name: string | null, projectId: string) =>
	name === key('mine', projectId) || name === key('book', projectId);
