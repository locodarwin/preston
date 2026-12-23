// The words this app's rows say are right on a note: the person's own, the
// subnotebook's the note is in, and the notebook's.
import type { DictionaryWord } from '../sync/entities';
import type { WordList } from './wordLists';

/** Whose list a word goes on: one's own, the subnotebook's or the notebook's. */
export type ListOf = 'mine' | 'subnotebook' | 'notebook';

/**
 * The lists that count on a note of a subnotebook, or in Unfiled when it is null.
 * Another subnotebook's words, and another person's, are no help here.
 */
export function listsFor(
	words: readonly DictionaryWord[],
	me: string,
	subnotebookId: string | null
): WordList[] {
	const lists = new Map<string, string[]>();
	for (const w of words) {
		const of: ListOf | null = w.userId
			? w.userId === me
				? 'mine'
				: null
			: w.subnotebookId
				? w.subnotebookId === subnotebookId
					? 'subnotebook'
					: null
				: 'notebook';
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
