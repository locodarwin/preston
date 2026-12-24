// What follows this device's databases goes on after a reading of one was cut off, as
// when the browser or another tab closed it: a live query ends then without a word.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const { recoveredDB } = await import('../recovered/store');
const { recovered } = await import('../recovered/recovered.svelte');
const { local } = await import('./db');
const { waiting } = await import('./waiting.svelte');
const { follow } = await import('./follow');

const text = { user: 'ada', ws: 'w1', key: 'note:n', kind: 'note' as const, name: 'Hose' };
const kept = { ...text, where: '', at: '', why: '', parts: [], ops: [], updates: [] };
const picture = { ws: 'w1', user: 'ada', file: '', subnotebook: '', note: 'n', name: 'p.png' };

let stop = () => {};
beforeEach(async () => {
	await recoveredDB.texts.clear();
	await local.pictures.clear();
});
afterEach(() => {
	stop();
	vi.restoreAllMocks();
});

/** Closes a database some steps from now, and opens it again, as signing out may. */
async function closeIn(steps: number, db: typeof local | typeof recoveredDB) {
	for (let i = 0; i < steps; i++) await new Promise((r) => setImmediate(r));
	db.close();
	await new Promise((r) => setTimeout(r, 10));
	await db.open();
}
const at = Array.from({ length: 12 }, (_, i) => i);

describe('a reading that is cut off', () => {
	it.each(at)('is made again for the count of Recovered text (%i steps in)', async (n) => {
		await recoveredDB.texts.add({ ...kept });
		stop = recovered.follow('ada');
		await closeIn(n, recoveredDB);
		await vi.waitFor(() => expect(recovered.count).toBe(1));
		await recoveredDB.texts.add({ ...kept });
		await closeIn(n, recoveredDB);
		await vi.waitFor(() => expect(recovered.count).toBe(2));
	});

	it.each(at)('is made again for the pictures that wait (%i steps in)', async (n) => {
		const p = { ...picture, mime: 'image/png', bytes: new ArrayBuffer(1) };
		await local.pictures.add({ ...p, id: 'p1' });
		stop = waiting.follow('ada');
		await closeIn(n, local);
		await vi.waitFor(() => expect(waiting.count).toBe(1));
		await local.pictures.add({ ...p, id: 'p2' });
		await closeIn(n, local);
		await vi.waitFor(() => expect(waiting.count).toBe(2));
	});
});

it('says nothing more once it is stopped', async () => {
	const said: number[] = [];
	stop = follow(
		async () => recoveredDB.texts.count(),
		(n) => said.push(n),
		() => {}
	);
	await vi.waitFor(() => expect(said).toEqual([0]));
	stop();
	await recoveredDB.texts.add({ ...kept });
	await closeIn(0, recoveredDB);
	await new Promise((r) => setTimeout(r, 250));
	expect(said).toEqual([0]);
});

it('is made again though what an earlier one gave is heard after it was cut off', async () => {
	const live: { read: () => Promise<unknown>; next: (value: unknown) => void }[] = [];
	const liveQuery = (read: () => Promise<unknown>) => ({
		subscribe({ next }: { next: (value: unknown) => void }) {
			live.push({ read, next });
			return { unsubscribe() {} };
		}
	});
	vi.resetModules();
	vi.doMock('dexie', () => ({ liveQuery }));
	const { follow } = await import('./follow');
	vi.doUnmock('dexie');
	let closed = false;
	const said: number[] = [];
	stop = follow(
		async () => {
			if (closed) throw Object.assign(new Error('Closed.'), { name: 'DatabaseClosedError' });
			return 1;
		},
		(n) => said.push(n),
		() => {}
	);
	const first = await live[0].read();
	closed = true;
	await expect(live[0].read()).rejects.toThrow('Closed.');
	live[0].next(first);
	expect(said).toEqual([1]);
	await vi.waitFor(() => expect(live).toHaveLength(2));
});
