// A drawing's changes in its rows, through the engine with a stand-in for IndexedDB.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		GET: async (path: string) =>
			path.endsWith('/bootstrap')
				? { seq: 0, epoch: 'e', subnotebooks: {}, rows: [] }
				: { seq: 0, more: false, changes: [] }
	}
}));

const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { makeDrawing, shapesOf, writeShapes } = await import('./drawings.svelte');
const { DRAWING_STARTERS } = await import('../drawing');

const ws = 'w1';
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

const starter = DRAWING_STARTERS.find((s) => s.id === 'flowchart')!;
const valuesOf = (id: string) => engine.replica(ws)!.get('drawing_shape', id)!.values;

describe('changes to a drawing', () => {
	it('show at once, are written together, and send only the fields that changed', async () => {
		const id = await makeDrawing(ws, 'n1', 'ada', starter);
		const [a, b] = shapesOf(ws, 'n1', id);
		await local.outbox.clear();
		const done = writeShapes(ws, 'n1', id, [
			{ id: a.id, set: { text: 'New' } },
			{ id: b.id, gone: true }
		]);
		expect(shapesOf(ws, 'n1', id).some((s) => s.id === b.id)).toBe(false);
		expect(shapesOf(ws, 'n1', id).find((s) => s.id === a.id)!.text).toBe('New');
		await done;
		const sent = await local.outbox.toArray();
		expect(JSON.stringify(sent)).toContain('"New"');
		expect(JSON.stringify(sent)).not.toContain('"box"');
	});
	it('keep the parts of a style that another window, or a newer app, wrote', async () => {
		const id = await makeDrawing(ws, 'n1', 'ada', starter);
		const [a] = shapesOf(ws, 'n1', id);
		await engine.mutate(ws, 'drawing_shape', a.id, {
			style: { fill: 'blue', bold: true, later: { x: 1 } }
		});
		await writeShapes(ws, 'n1', id, [{ id: a.id, set: { style: { bold: null, turn: 45 } } }]);
		expect(valuesOf(a.id).style).toEqual({ fill: 'blue', turn: 45, later: { x: 1 } });
	});
	it('leave out an old color that is none, which the server would refuse the change for', async () => {
		const id = await makeDrawing(ws, 'n1', 'ada', starter);
		const [a] = shapesOf(ws, 'n1', id);
		await engine.mutate(ws, 'drawing_shape', a.id, {
			style: { fill: 'Yellow', stroke: 'light blue', later: 1 }
		});
		await writeShapes(ws, 'n1', id, [{ id: a.id, set: { style: { bold: true } } }]);
		expect(valuesOf(a.id).style).toEqual({ fill: 'Yellow', bold: true, later: 1 });
	});
	it('bring back a shape that was deleted, as it was', async () => {
		const id = await makeDrawing(ws, 'n1', 'ada', starter);
		const now = () => shapesOf(ws, 'n1', id).sort((x, y) => (x.sortKey < y.sortKey ? -1 : 1));
		const before = now();
		await writeShapes(ws, 'n1', id, [{ id: before[0].id, gone: true }]);
		expect(shapesOf(ws, 'n1', id)).toHaveLength(before.length - 1);
		await writeShapes(ws, 'n1', id, [{ id: before[0].id, gone: false }]);
		expect(now()).toEqual(before);
	});
});
