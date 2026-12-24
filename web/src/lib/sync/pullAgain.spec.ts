// A server that is reached and fails to give what is new, as one that is starting again
// behind a proxy: it is asked again, soon and then ever later, though nobody changes anything.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let asked: number[] = [];
let answer: () => unknown;
/** Whoever asks for what came after less than this is to start again. */
let from = 0;
const row = { entity: 'note', id: 's', clocks: { title: '1' }, fields: { title: 'Hose' } };
const there = { seq: 1, epoch: 'e', more: false, changes: [], rows: [row] };

vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		GET: async (path: string, init?: { params: { query: { epoch?: string; after?: number } } }) => {
			if (!path.includes('/sync/')) return {};
			asked.push(Date.now());
			const got = answer();
			const { epoch, after = 0 } = init?.params.query ?? {};
			if (path.endsWith('/changes') && (!epoch || after < from))
				throw new ApiError('gone', 'Start again.', 410);
			return got;
		},
		POST: async () => ({ results: [] })
	}
}));

const { ApiError } = await import('../api/client');
const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');

const ws = 'w1';
const fails = (status: number, retryAfter?: number) => () => {
	throw new ApiError('internal', 'Something went wrong.', status, retryAfter);
};
const pass = async (seconds: number) => {
	for (let i = 0; i < seconds; i++) {
		await vi.advanceTimersByTimeAsync(1000);
		for (let j = 0; j < 5; j++) await new Promise((done) => setImmediate(done));
	}
};
/** Seconds between the times it was asked. */
const waits = () => asked.slice(1).map((t, i) => Math.round((t - asked[i]) / 1000));

beforeEach(async () => {
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('document', new EventTarget());
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	await wipeLocal();
	[answer, from] = [() => there, 0];
	engine.user = 'ada';
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
	engine.stop();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('is asked for news again, with growing waits, and from the start the next time', async () => {
	await engine.start([ws]);
	asked = [];
	answer = fails(502);
	await engine.pull(ws);
	await pass(20);
	expect(waits()).toEqual([1, 2, 4, 8]);
	expect(engine.isBehind(ws)).toBe(true);
	answer = () => there;
	await pass(20);
	expect(engine.isBehind(ws)).toBe(false);
	const n = asked.length;
	await pass(100);
	expect(asked).toHaveLength(n);

	asked = [];
	answer = fails(500);
	await engine.pull(ws);
	await pass(4);
	expect(waits()).toEqual([1, 2]);
});

it('is asked for a first copy again', async () => {
	answer = fails(500);
	await engine.start([ws]);
	expect(engine.hasCopy(ws)).toBe(false);
	answer = () => there;
	await pass(3);
	expect(engine.hasCopy(ws)).toBe(true);
});

it.each([
	['the first one', true],
	['a later one', false]
])('gives the whole copy again when this device had no room for it: %s', async (_, first) => {
	const put = vi.spyOn(local.rows, 'bulkPut');
	const full = () =>
		put.mockImplementationOnce((() =>
			Promise.reject(new DOMException('No room.', 'QuotaExceededError'))) as never);
	if (first) full();
	await engine.start([ws]);
	if (!first) {
		// What this person may see has changed, so it is all to be read anew.
		from = 2;
		answer = () => ({ ...there, seq: 2 });
		await local.rows.clear();
		full();
		await engine.pull(ws);
	}
	expect(await local.rows.count()).toBe(0);
	expect(engine.isBehind(ws)).toBe(true);
	await pass(5);
	expect((await local.rows.toArray()).map((r) => r.values.title)).toEqual(['Hose']);
	expect((await local.meta.get(ws))?.seq).toBe(first ? 1 : 2);
	expect(engine.isBehind(ws)).toBe(false);
	expect(engine.state).toBe('synced');
});

it('is left alone for as long as it says', async () => {
	await engine.start([ws]);
	asked = [];
	answer = fails(503, 30);
	await engine.pull(ws);
	await pass(35);
	expect(waits()).toEqual([30]);
});

it('keeps rows of a kind it doesn’t know, for the version that will, and goes on', async () => {
	const later = {
		entity: 'wall_calendar',
		id: 'x',
		clocks: { name: '1' },
		fields: { name: 'New' }
	};
	answer = () => ({ ...there, rows: [later, row] });
	await engine.start([ws]);
	answer = () => ({ ...there, seq: 2, changes: [{ ...later, id: 'y', seq: 2 }] });
	await engine.pull(ws);
	expect(engine.isBehind(ws)).toBe(false);
	const replica = engine.replica(ws)!;
	expect(replica.get('note', 's')?.values.title).toBe('Hose');
	expect(replica.get('wall_calendar' as 'note', 'y')?.values).toEqual({ name: 'New' });
	expect(await local.rows.count()).toBe(3);
});
