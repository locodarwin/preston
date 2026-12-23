// A device whose clock is wrong: nothing written on it is refused or lost, or wins over
// what others wrote later, and what is stored on it comes to have the server's clocks.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Op } from './replica.svelte';

const MINUTE = 60_000;
/** How far the device's clock is off, and what the time really is. */
let off = 0;
const real = Date.now.bind(Date);

/** The server: one note's row, as the real one merges into it. */
const note = { values: {} as Record<string, unknown>, clocks: {} as Record<string, string> };
let seq = 1;
let isDown = false;
let refused = 0;
/** What the last answers said the time was, in place of the right one. */
let says = () => real();
const write = (op: Pick<Op, 'hlc' | 'fields'>) => {
	seq++;
	for (const [k, v] of Object.entries(op.fields))
		if (op.hlc > (note.clocks[k] ?? '')) [note.values[k], note.clocks[k]] = [v, op.hlc];
};
const row = () => ({
	...{ entity: 'note', id: 's', seq },
	...{ fields: { ...note.values }, clocks: { ...note.clocks } }
});

const { deviceClock } = await import('./deviceClock');
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const client = await actual<typeof import('../api/client')>();
	const down = () => {
		if (isDown) throw new client.ApiError('network', 'No connection.', 0);
	};
	return {
		...client,
		call: async (p: Promise<unknown>) => {
			const began = Date.now();
			try {
				return await p;
			} finally {
				if (!isDown) deviceClock.learn(says(), began);
			}
		},
		api: {
			GET: async (path: string) => {
				down();
				if (path === '/auth/state') return { epoch: 'e' };
				if (path.endsWith('/bootstrap')) return { seq, epoch: 'e', rows: [row()] };
				return { seq, more: false, changes: [row()] };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				down();
				if (body.ops.some((op) => Number(op.hlc.slice(0, 13)) > real() + MINUTE)) {
					refused++;
					throw new client.ApiError('clock_ahead', 'This device’s clock is ahead.', 409);
				}
				expect(body.ops.some((op) => 'made' in op)).toBe(false);
				body.ops.forEach(write);
				return { results: body.ops.map((op) => ({ opId: op.opId, status: 'applied' })), seq };
			}
		}
	};
});
const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { toasts } = await import('../toasts.svelte');

const ws = 'w1';
const at = (ms: number, node = 'elsewhere') => `${ms}-0000-${node}`;
const set = (fields: Record<string, string>) => engine.mutate(ws, 'note', 's', fields);
const here = () => engine.replica(ws)!.get('note', 's')!;

beforeEach(async () => {
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	vi.spyOn(Date, 'now').mockImplementation(() => real() + off);
	[off, isDown, refused, seq] = [0, false, 0, 1];
	says = () => real();
	const old = at(real() - 600 * MINUTE);
	note.values = { title: 'Shed', subnotebook_id: 'p' };
	note.clocks = { title: old, subnotebook_id: old };
	engine.user = 'ada';
	await engine.start([ws]);
	await engine.pull(ws);
});
afterEach(async () => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	await wipeLocal();
});

it.each([3, 600, -600])('of %i minutes costs nothing written with no connection', async (m) => {
	isDown = true;
	off = m * MINUTE;
	await set({ title: 'Green' });
	await set({ title: 'Green shed' });
	isDown = false;
	await engine.flush();
	expect(note.values.title).toBe('Green shed');
	expect(Math.abs(Number(note.clocks.title.slice(0, 13)) - real())).toBeLessThan(5000);
	// The device holds what the server does, with the same clock.
	expect(here().clocks.title).toBe(note.clocks.title);
	expect((await local.rows.get([ws, 'note', 's']))?.clocks.title).toBe(note.clocks.title);
	expect(await local.outbox.count()).toBe(0);
	expect(engine.state).toBe('synced');
	// Someone else has the last word when they write last.
	write({ hlc: at(real() + 1000), fields: { title: 'Theirs' } });
	await engine.pull(ws);
	expect(here().values.title).toBe('Theirs');
});

it('of a device that was ahead does not win over what was written after it', async () => {
	isDown = true;
	off = 600 * MINUTE;
	await set({ title: 'Mine' });
	write({ hlc: at(real() + 1000), fields: { title: 'Theirs' } });
	isDown = false;
	await engine.flush();
	expect(note.values.title).toBe('Theirs');
	expect(here().values.title).toBe('Theirs');
});

it('keeps an edit that the server still finds too far ahead, and says why', async () => {
	// It says another time than it goes by.
	says = () => real() + 10 * MINUTE;
	await engine.pull(ws);
	await set({ title: 'Mine' });
	// The first time may be a server that is starting again, so it is told the second time.
	await engine.flush();
	await engine.flush();
	expect(refused).toBeGreaterThan(0);
	expect(note.values.title).toBe('Shed');
	expect(here().values.title).toBe('Mine');
	expect(await local.outbox.count()).toBe(1);
	expect(engine.state).toBe('waiting');
	const said = toasts.items.map((t) => t.message);
	expect(said).toEqual([expect.stringContaining('This device’s clock is ahead.')]);
	says = () => real();
	await engine.flush();
	expect(note.values.title).toBe('Mine');
	expect(await local.outbox.count()).toBe(0);
});
