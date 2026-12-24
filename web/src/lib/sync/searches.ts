// Saved searches: what someone searches for again and again, under a name. Rows like any
// other, so they are on each of this person's devices, and nobody else ever has them.
import { keyToPlace } from '../reorder';
import { uuid } from '../uuid';
import type { Filter } from '../find/match';
import { keyAfter, replicaOf } from './data';
import { rightNow } from './deviceClock';
import { engine } from './engine.svelte';

/** Keeps a search under a name, last in the list, and gives its ID. */
export async function saveSearch(
	ws: string,
	search: { name: string; query: string; filters: Filter[] }
): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'saved_search', id, (r) => ({
		user_id: engine.user,
		...search,
		sort_key: keyAfter(r.searches())
	}));
	return id;
}

/** Another name for one, or other things that it looks for. */
export const changeSearch = (
	ws: string,
	id: string,
	fields: { name?: string; query?: string; filters?: Filter[] }
): Promise<void> => engine.mutate(ws, 'saved_search', id, fields);

export const deleteSearch = (ws: string, id: string): Promise<void> =>
	engine.mutate(ws, 'saved_search', id, { deleted_at: rightNow() });

/** Moves one up or down a place. */
export function moveSearch(ws: string, id: string, by: -1 | 1): Promise<void> {
	const list = replicaOf(ws).searches();
	const at = list.findIndex((s) => s.id === id);
	const to = at + by;
	const key = at < 0 || to < 0 || to >= list.length ? null : keyToPlace(list, id, to);
	return key === null
		? Promise.resolve()
		: engine.mutate(ws, 'saved_search', id, { sort_key: key });
}
