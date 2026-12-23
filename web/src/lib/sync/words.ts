// The words a person teaches the spell checker: rows like any other, so they
// are there on every device, and a word added offline on two is one word.
import { rightNow } from './deviceClock';
import { session } from '../session.svelte';
import type { ListOf } from '../spelling/lists';
import { engine } from './engine.svelte';
import { wordId } from './workedids';

/**
 * Adds a word to one's own list, a subnotebook's or the notebook's, or takes it off.
 * The subnotebook is the note's; a note in Unfiled has none.
 */
export function setWord(
	ws: string,
	list: ListOf,
	subnotebookId: string | null,
	word: string,
	on: boolean
): Promise<void> {
	const text = word.trim();
	const me = engine.user ?? session.user?.id ?? null;
	const owner = list === 'mine' ? me : list === 'subnotebook' ? subnotebookId : null;
	if (!text || (list !== 'notebook' && !owner)) return Promise.resolve();
	const id = wordId(ws, owner, text);
	const known = engine.replica(ws)?.get('dictionary_word', id);
	if (!known && !on) return Promise.resolve();
	return engine.mutate(ws, 'dictionary_word', id, {
		...(known
			? {}
			: {
					word: text,
					user_id: list === 'mine' ? owner : null,
					subnotebook_id: list === 'subnotebook' ? owner : null
				}),
		...(on ? { ignored: false } : {}),
		deleted_at: on ? null : rightNow()
	});
}
