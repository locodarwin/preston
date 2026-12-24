import { afterEach, beforeEach, expect, it } from 'vitest';
import { saySearch } from '../components/find/sayFilter';
import type { Filter } from '../find/match';
import { engine } from './engine.svelte';
import type { Row } from './replica.svelte';
import { changeSearch, deleteSearch, moveSearch, saveSearch } from './searches';

let ws = '';
beforeEach(() => {
	ws = `searches-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
});
const names = () =>
	engine
		.replica(ws)!
		.searches()
		.map((s) => s.name);
const save = (name: string, query = name) => saveSearch(ws, { name, query, filters: [] });

it('a search is kept as it was typed, for the one who made it', async () => {
	const filters: Filter[] = [{ kind: 'in', id: null }];
	const id = await saveSearch(ws, { name: 'Frames', query: 'later:x -"cold  frame"', filters });
	expect(engine.replica(ws)!.get('saved_search', id)?.values).toMatchObject({
		user_id: 'ada',
		name: 'Frames',
		query: 'later:x -"cold  frame"',
		filters
	});
	await changeSearch(ws, id, { name: 'Glass' });
	expect(engine.replica(ws)!.searches()).toMatchObject([{ name: 'Glass', filters }]);
});

it('they keep their order, a new one last, and each moves a place at a time', async () => {
	const one = await save('One');
	await save('Two');
	const three = await save('Three');
	expect(names()).toEqual(['One', 'Two', 'Three']);
	await moveSearch(ws, three, -1);
	expect(names()).toEqual(['One', 'Three', 'Two']);
	await moveSearch(ws, one, -1);
	expect(names()).toEqual(['One', 'Three', 'Two']);
	await moveSearch(ws, one, 1);
	expect(names()).toEqual(['Three', 'One', 'Two']);
	await deleteSearch(ws, one);
	expect(names()).toEqual(['Three', 'Two']);
});

it('what a later version keeps in one is said to be newer, and breaks nothing', () => {
	const later = { kind: 'color', of: 'red' } as unknown as Filter;
	expect(saySearch({ query: ' frame ', filters: [later] }, ws)).toBe('frame · Something newer');
	expect(saySearch({ query: '', filters: [] }, ws)).toBe('Every note');
	const odd = { user_id: 'ada', name: 'Odd', query: null, filters: 'x', deleted_at: null };
	engine.sample(ws, [
		{ entity: 'saved_search', id: 's', values: odd, clocks: {} } as unknown as Row
	]);
	expect(engine.replica(ws)!.searches()).toMatchObject([{ name: 'Odd', query: '', filters: [] }]);
});
