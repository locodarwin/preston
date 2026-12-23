import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const goto = vi.fn(async (href: string, options?: object) => void [href, options]);
vi.mock('$app/navigation', () => ({ goto }));

const { quickNote } = await import('./quickNote');
const { session } = await import('./session.svelte');
const { engine } = await import('./sync/engine.svelte');
const { freshNote } = await import('./components/notes/fresh.svelte');

let ws = '';
beforeEach(() => {
	ws = `quick-${Math.random()}`;
	engine.user = 'ada';
	engine.sample(ws, []);
	vi.spyOn(session, 'notebook', 'get').mockImplementation(() => ({ id: ws }) as never);
	goto.mockClear();
});
afterEach(() => {
	engine.dropSample(ws);
	engine.user = null;
	vi.restoreAllMocks();
});

it('makes a note in Unfiled and opens it, ready to be named', async () => {
	await quickNote();
	const [note, ...rest] = engine.replica(ws)!.unfiled();
	expect(rest).toEqual([]);
	expect(note).toMatchObject({ subnotebookId: null, unfiledBy: 'ada', title: '' });
	expect(goto).toHaveBeenCalledWith(`/unfiled?note=${note.id}`, { reset: false });
	expect(freshNote.note).toEqual({ id: note.id, named: false, body: '' });
});

it('makes one however often it is asked while it does', async () => {
	await Promise.all([quickNote(), quickNote(), quickNote()]);
	expect(engine.replica(ws)!.unfiled()).toHaveLength(1);
});

it('does nothing before the notebook is on this device', async () => {
	engine.dropSample(ws);
	await quickNote();
	expect(goto).not.toHaveBeenCalled();
});
