// What is put back from the history while something else goes on: it goes into
// the scene it was asked for or nowhere, and its undo takes back that alone.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Manuscript } from '../../manuscript/manuscript';
import { Hub } from '../../manuscript/memory';
import { Writer } from '../../manuscript/sample';
import type { BookText, Draft } from '../../drafts';

/** The texts of the draft, which come when `arrive` is called. */
let texts: Record<string, string> = {};
let arrive = () => {};
const load = vi.fn(
	() =>
		new Promise<BookText>((done) => {
			arrive = () => done({ textOf: (id: string) => texts[id] ?? '' } as BookText);
		})
);
const restoring = vi.fn();
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../../drafts', () => ({
	draftById: () => ({ name: 'Draft 1' }),
	draftsOf: () => [],
	loadDraft: () => load(),
	mayMakeDrafts: () => true,
	restoreBook: (...args: unknown[]) => restoring(...args),
	restoreScene: vi.fn()
}));
const sections = new Map<string, object>();
vi.mock('../../sync/engine.svelte', () => ({
	engine: {
		state: 'synced',
		replica: () => ({
			section: (id: string) => sections.get(id),
			sections: () => [],
			anyProject: () => ({ language: 'en-US' })
		})
	}
}));

const { BookHistory } = await import('./history.svelte');
const { toasts } = await import('../../toasts.svelte');

const text = (ms: Manuscript, id: string) => ms.textNode(id)!.textContent;
const said = () => toasts.items.map((t) => t.message);
/** Someone at the first of two scenes, with it as a draft has it on the screen. */
async function aBook() {
	const hub = new Hub();
	const maker = hub.join({ id: 'x', name: '', color: 'gray' });
	const w = new Writer(maker);
	const s1 = w.add('scene', null, 'Arrival', ['It was nine.']);
	const s2 = w.add('scene', null, 'Morning', ['Written anew.']);
	maker.leave();
	const ms = await Manuscript.open(hub.join({ id: 'anna', name: 'Anna', color: 'blue' }));
	texts = { [s1]: 'It was six.', [s2]: 'It was light.' };
	sections.clear();
	for (const [id, title] of [
		[s1, 'Arrival'],
		[s2, 'Morning']
	])
		sections.set(id, { id, title, kind: 'scene', deletedAt: null });
	const history = new BookHistory('w1', 'p1');
	history.book = ms;
	history.setSection(s1);
	history.view = { kind: 'scene', draft: 'd1' };
	history.compared = history.view;
	return { ms, history, s1, s2 };
}
const type = (ms: Manuscript, words: string) => ms.view.dispatch(ms.state.tr.insertText(words, 2));

beforeEach(() => {
	toasts.items = [];
	load.mockClear();
	restoring.mockReset();
});

describe('a restore that waits for its text', () => {
	it('goes into the scene it was asked for', async () => {
		const { ms, history, s1, s2 } = await aBook();
		const done = history.restoreChosen();
		expect(history.busy).toBe(true);
		arrive();
		await done;
		expect([text(ms, s1), text(ms, s2)]).toEqual(['It was six.', 'Written anew.']);
		expect(said()).toEqual(['Restored Arrival from Draft 1']);
		expect([history.busy, history.view]).toEqual([false, null]);
	});

	it('changes nothing, and says so, once another scene is open', async () => {
		const { ms, history, s1, s2 } = await aBook();
		const done = history.restoreChosen();
		history.setSection(s2);
		arrive();
		await done;
		expect([text(ms, s1), text(ms, s2)]).toEqual(['It was nine.', 'Written anew.']);
		expect(said()).toEqual(["Arrival wasn't restored: another section was opened first."]);
		expect(history.busy).toBe(false);
	});

	it('changes nothing, and says so, once its history is closed', async () => {
		const { ms, history, s1 } = await aBook();
		const done = history.restoreFromDraft(
			{ id: 'd1', name: 'Draft 1' } as Draft,
			{ id: s1 } as never,
			'Arrival'
		);
		history.close();
		arrive();
		expect(await done).toBe(false);
		expect(text(ms, s1)).toBe('It was nine.');
		expect(said()).toEqual(["Arrival wasn't restored: its history was closed first."]);
	});

	it('waits for the comparison to be shown, and for another restore', async () => {
		const { history } = await aBook();
		history.compared = null;
		await history.restoreChosen();
		expect(load).not.toHaveBeenCalled();
		history.compared = history.view;
		const done = history.restoreChosen();
		await history.restoreChosen();
		arrive();
		await done;
		expect(said()).toEqual(['Restored Arrival from Draft 1']);
	});

	it('leaves what was opened to read meanwhile open', async () => {
		const { history } = await aBook();
		restoring.mockImplementation(async () => {
			history.view = { kind: 'read', draft: 'd2' };
			return { before: 'd3' };
		});
		expect(await history.restoreBook({ id: 'd1', name: 'Draft 1' } as Draft)).toBe(true);
		expect(restoring).toHaveBeenCalledWith('w1', 'd1');
		expect(history.view).toEqual({ kind: 'read', draft: 'd2' });
	});
});

describe('the undo keys in the history', () => {
	it('take back what was put back, do it again, and touch nothing typed', async () => {
		const { ms, history, s1 } = await aBook();
		type(ms, 'Now ');
		const typed = text(ms, s1);
		history.undo();
		history.redo();
		expect(text(ms, s1)).toBe(typed);
		const done = history.restoreChosen();
		arrive();
		await done;
		history.undo();
		expect(text(ms, s1)).toBe(typed);
		history.undo();
		expect(text(ms, s1)).toBe(typed);
		history.redo();
		expect(text(ms, s1)).toBe('It was six.');
		// Something typed since is the last thing done, and it is not from here.
		type(ms, 'Then ');
		const now = text(ms, s1);
		history.undo();
		history.redo();
		expect(text(ms, s1)).toBe(now);
	});

	it('go back over what was done in its order', async () => {
		const { ms, history, s1 } = await aBook();
		const done = history.restoreChosen();
		arrive();
		await done;
		const back = vi.fn(async () => {});
		history.did('Moved a draft to the trash', back);
		history.undo();
		expect(back).toHaveBeenCalledOnce();
		expect(said()).not.toContain('Moved a draft to the trash');
		expect(text(ms, s1)).toBe('It was six.');
		history.undo();
		expect(back).toHaveBeenCalledOnce();
		expect(text(ms, s1)).toBe('It was nine.');
	});
});
