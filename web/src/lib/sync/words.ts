// The words a person teaches the spell checker: rows like any other, so they
// are there on every device, and a word added offline on two is one word.
import { session } from '../session.svelte';
import type { ListOf } from '../spelling/lists';
import { engine } from './engine.svelte';
import { wordId } from './workedids';

/**
 * Adds a word to one's own list, a project's or the library's, or takes it off.
 * The project is the page's; a page in Unfiled has none.
 */
export function setWord(
	ws: string,
	list: ListOf,
	projectId: string | null,
	word: string,
	on: boolean
): Promise<void> {
	const text = word.trim();
	const me = engine.user ?? session.user?.id ?? null;
	const owner = list === 'mine' ? me : list === 'project' ? projectId : null;
	if (!text || (list !== 'library' && !owner)) return Promise.resolve();
	const id = wordId(ws, owner, text);
	const known = engine.replica(ws)?.get('dictionary_word', id);
	if (!known && !on) return Promise.resolve();
	return engine.mutate(ws, 'dictionary_word', id, {
		...(known
			? {}
			: {
					word: text,
					user_id: list === 'mine' ? owner : null,
					project_id: list === 'project' ? owner : null
				}),
		...(on ? { ignored: false } : {}),
		deleted_at: on ? null : new Date().toISOString()
	});
}
