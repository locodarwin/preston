import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const goto = vi.fn();
const state = { page: { url: new URL('http://localhost/projects/house?page=hose') } };
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$app/state', () => state);

const { pagesGone } = await import('./pagesGone');
const { createProject } = await import('./sync/data');
const { engine } = await import('./sync/engine.svelte');
const { toasts } = await import('./toasts.svelte');

let ws = '';
let house = '';
const blur = vi.fn();
const gone = (projectId: string | null) => [{ id: 'hose', projectId, name: 'Hose' }];

beforeEach(async () => {
	ws = `gone-${Math.random()}`;
	engine.sample(ws, []);
	house = await createProject(ws, { name: 'House' });
	state.page.url = new URL('http://localhost/projects/house?page=hose');
	vi.stubGlobal('document', { activeElement: { blur } });
	toasts.items = [];
	vi.clearAllMocks();
});
afterEach(() => {
	engine.dropSample(ws);
	vi.unstubAllGlobals();
});

it('closes the page that is open, onto the project it was in, and says so', () => {
	pagesGone(ws, gone(house), false);
	expect(blur).toHaveBeenCalled();
	expect(goto).toHaveBeenCalledWith(`/projects/${house}`, { replace: true });
	expect(toasts.items.map((t) => t.message)).toEqual([
		'"Hose" was moved or deleted, so it closed here.'
	]);
});

it('goes to Unfiled for one of those, and to the library when the project has gone too', () => {
	pagesGone(ws, gone(null), false);
	expect(goto).toHaveBeenLastCalledWith('/unfiled', { replace: true });
	pagesGone(ws, gone('elsewhere'), false);
	expect(goto).toHaveBeenLastCalledWith('/', { replace: true });
});

it('says nothing more when the person has been told of words that were kept', () => {
	pagesGone(ws, gone(house), true);
	expect(goto).toHaveBeenCalled();
	expect(toasts.items).toEqual([]);
});

it('leaves someone who is looking at something else alone', () => {
	state.page.url = new URL('http://localhost/projects/house?page=other');
	pagesGone(ws, gone(house), false);
	expect(blur).not.toHaveBeenCalled();
	expect(goto).not.toHaveBeenCalled();
	expect(toasts.items).toEqual([]);
});
