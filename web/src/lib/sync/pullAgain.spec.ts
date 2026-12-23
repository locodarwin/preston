// A server that is reached and fails to give what is new, as one that is starting again
// behind a proxy: it is asked again, soon and then ever later, though nobody changes anything.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let asked: number[] = [];
let answer: () => unknown;
const there = { seq: 1, epoch: 'e', more: false, changes: [], rows: [] };

vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		GET: async (path: string, init?: { params: { query: { epoch?: string } } }) => {
			if (!path.includes('/sync/')) return {};
			asked.push(Date.now());
			const got = answer();
			if (path.endsWith('/changes') && !init?.params.query.epoch)
				throw new ApiError('gone', 'Start again.', 410);
			return got;
		},
		POST: async () => ({ results: [] })
	}
}));

const { ApiError } = await import('../api/client');
const { engine } = await import('./engine.svelte');
const { wipeLocal } = await import('./db');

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
	answer = () => there;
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

it('is left alone for as long as it says', async () => {
	await engine.start([ws]);
	asked = [];
	answer = fails(503, 30);
	await engine.pull(ws);
	await pass(35);
	expect(waits()).toEqual([30]);
});
