// The words this app's rows say are right on a page: the person's own, the
// project's the page is in, and the library's.
import type { DictionaryWord } from '../sync/entities';
import type { WordList } from './wordLists';

/** Whose list a word goes on: one's own, the project's or the library's. */
export type ListOf = 'mine' | 'project' | 'library';

/**
 * The lists that count on a page of a project, or in Unfiled when it is null.
 * Another project's words, and another person's, are no help here.
 */
export function listsFor(
	words: readonly DictionaryWord[],
	me: string,
	projectId: string | null
): WordList[] {
	const lists = new Map<string, string[]>();
	for (const w of words) {
		const of: ListOf | null = w.userId
			? w.userId === me
				? 'mine'
				: null
			: w.projectId
				? w.projectId === projectId
					? 'project'
					: null
				: 'library';
		if (!of) continue;
		const id = w.ignored ? `${of}-ignored` : of;
		const list = lists.get(id);
		if (list) list.push(w.word);
		else lists.set(id, [w.word]);
	}
	return [...lists].map(([id, words]) => ({
		id,
		words: words.sort(),
		ignored: id.endsWith('-ignored')
	}));
}
