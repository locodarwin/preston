// Edits saved in one write, through the engine with a stand-in for IndexedDB.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		GET: async (path: string) =>
			path.endsWith('/bootstrap')
				? { seq: 0, epoch: 'e', rows: [] }
				: { seq: 0, more: false, changes: [] }
	}
}));

const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { createProject, createSection, deleteSection, updateSection } = await import('./data');

const ws = 'w1';
const titles = () =>
	engine
		.replica(ws)!
		.sections('p')
		.map((s) => s.title);
const stored = async () =>
	(await local.rows.where('ws').equals(ws).toArray()).map((r) => r.values.title);

beforeEach(async () => {
	const target = { addEventListener: () => {}, removeEventListener: () => {} };
	vi.stubGlobal('window', target);
	vi.stubGlobal('document', target);
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	await wipeLocal();
	vi.spyOn(engine, 'flush').mockResolvedValue();
	engine.user = 'ada';
	await engine.start([ws]);
});
afterEach(() => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const two = () => {
	void engine.mutate(ws, 'section', 'a', { project_id: 'p', title: 'A', sort_key: 'a1' });
	void engine.mutate(ws, 'section', 'b', { project_id: 'p', title: 'B', sort_key: 'a2' });
	void engine.mutate(ws, 'section', 'a', { title: 'A2' });
};

describe('edits made together', () => {
	it('show at once, are saved in one write, in order, and undo as one', async () => {
		const done = engine.together(ws, two);
		expect(titles()).toEqual(['A2', 'B']);
		await done;
		expect((await stored()).sort()).toEqual(['A2', 'B']);
		const ops = (await local.outbox.orderBy('n').toArray()).map((p) => p.op);
		expect(ops.map((o) => [o.id, o.fields.title])).toEqual([
			['a', 'A'],
			['b', 'B'],
			['a', 'A2']
		]);
		await engine.undo();
		expect(titles()).toEqual([]);
	});

	it('are all kept or none', async () => {
		vi.spyOn(local.outbox, 'bulkAdd').mockRejectedValueOnce(new Error('disk full'));
		await expect(engine.together(ws, two)).rejects.toThrow('disk full');
		expect(await stored()).toEqual([]);
		expect(await local.outbox.count()).toBe(0);
	});

	it("stay out of the app's undo when asked", async () => {
		await engine.mutate(ws, 'section', 'c', { project_id: 'p', title: 'C', sort_key: 'a0' });
		await engine.together(ws, two, { undoable: false });
		await engine.undo();
		expect(titles()).toEqual(['A2', 'B']);
	});

	it('take in the functions that change sections', async () => {
		const project = await createProject(ws, { name: 'P', type: 'novel' }, { empty: true });
		const chapter = await createSection(ws, project, { kind: 'chapter', title: 'One' });
		const scene = await createSection(ws, project, { kind: 'scene', parentId: chapter });
		await local.outbox.clear();
		const write = vi.spyOn(local.outbox, 'bulkAdd');
		await engine.together(ws, () => {
			void updateSection(ws, scene, { title: 'Dusk' });
			void createSection(ws, project, { kind: 'scene', title: 'Dawn' });
			void deleteSection(ws, chapter);
		});
		expect(write).toHaveBeenCalledTimes(1);
		expect(await local.outbox.count()).toBe(4);
		expect(
			engine
				.replica(ws)!
				.sections(project)
				.map((s) => s.title)
		).toEqual(['Dawn']);
	});

	it('are saved as far as they went when the change throws', async () => {
		const half = engine.together(ws, () => {
			two();
			throw new Error('no such place');
		});
		await expect(half).rejects.toThrow('no such place');
		expect((await stored()).sort()).toEqual(titles().sort());
	});
});
