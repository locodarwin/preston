// Words typed in a field, as they are sent: each edit says what the field was before it. One
// that was not sent goes for the next, which is then a change to what that one was made from.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mergeWords } from '../mergeWords';
import type { Op } from './replica.svelte';

/** What the server does with the next push: takes it, or loses it or the answer to it. */
let net: 'on' | 'off' | 'no answer' = 'on';
let pushed: Op[] = [];
let seq = 0;
let answer: Promise<void> | undefined;
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	const lost = () => new real.ApiError('network', 'No network.', 0);
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string) => {
				if (net === 'off') throw lost();
				if (path === '/auth/state') return { epoch: 'e' };
				if (path.endsWith('/bootstrap')) return { seq, epoch: 'e', rows: [] };
				return { seq, more: false, changes: [] };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				if (net === 'off') throw lost();
				pushed.push(...structuredClone(body.ops));
				await answer;
				if (net === 'no answer') throw lost();
				return {
					results: body.ops.map((op) => ({ opId: op.opId, status: 'applied' })),
					seq: ++seq
				};
			}
		}
	};
});
const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');

const ws = 'w1';
beforeEach(async () => {
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	[net, pushed, seq, answer] = ['on', [], 0, undefined];
	engine.user = 'ada';
	await engine.start([ws]);
	await engine.mutate(ws, 'subnotebook', 's', {
		name: 'Harbor',
		description: 'Dawn',
		sort_key: 'a0'
	});
	await engine.flush();
	pushed = [];
});
afterEach(async () => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	await wipeLocal();
});

const type = (description: string) =>
	engine.mutate(ws, 'subnotebook', 's', { description }, { typing: true });
/** Written on the device, each by itself. */
const kept = () => vi.waitFor(async () => expect(await local.outbox.count()).toBeGreaterThan(0));
const waiting = async () =>
	(await local.outbox.orderBy('n').toArray()).map((p) => [
		p.op.was?.description,
		p.op.fields.description
	]);
const sent = () => pushed.map((op) => [op.was?.description, op.fields.description]);
const flush = () => engine.flush().catch(() => {});

it('what was not sent yet is one change from what was there', async () => {
	net = 'off';
	// Two in the queue, then one more after they were written.
	void type('Dawn. The');
	void type('Dawn. The boat');
	await kept();
	await type('Dawn. The boat leaves');
	await vi.waitFor(async () =>
		expect(await waiting()).toEqual([['Dawn', 'Dawn. The boat leaves']])
	);
	net = 'on';
	await flush();
	expect(sent()).toEqual([['Dawn', 'Dawn. The boat leaves']]);
	expect(await waiting()).toEqual([]);
});

it('what the server may have stays, and the next is a change to that', async () => {
	net = 'no answer';
	await type('Dawn. The');
	await flush();
	await type('Dawn. The boat');
	await type('Dawn. The boat leaves');
	const both = [
		['Dawn', 'Dawn. The'],
		['Dawn. The', 'Dawn. The boat leaves']
	];
	await vi.waitFor(async () => expect(await waiting()).toEqual(both));
	[net, pushed] = ['on', []];
	await flush();
	expect(sent()).toEqual(both);
});

it('what is typed while the server has not answered is a change to what is on its way', async () => {
	let done = () => {};
	answer = new Promise((ok) => (done = ok));
	await type('Dawn. The');
	const going = flush();
	await vi.waitFor(() => expect(pushed).toHaveLength(1));
	await type('Dawn. The boat');
	await vi.waitFor(async () => expect(await waiting()).toHaveLength(2));
	done();
	await going;
	await flush();
	expect(sent()).toEqual([
		['Dawn', 'Dawn. The'],
		['Dawn. The', 'Dawn. The boat']
	]);
	expect(await waiting()).toEqual([]);
});

it('what someone else wrote in between is what the next is a change to', async () => {
	net = 'off';
	await type('Dawn. The');
	await kept();
	const replica = engine.replicas.get(ws)!;
	const theirs = { description: 'At Dawn. The' };
	replica.remote('subnotebook', 's', theirs, { description: `${Date.now() + 5}-0000-z` });
	await type('At Dawn. The boat');
	const both = [
		['Dawn', 'Dawn. The'],
		['At Dawn. The', 'At Dawn. The boat']
	];
	await vi.waitFor(async () => expect(await waiting()).toEqual(both));
});

/** The text the server ends up with, which puts each edit together with what it has. */
function onServer() {
	const once = new Map(pushed.map((op) => [op.opId, op]));
	let now = 'Dawn';
	for (const { was, fields } of once.values())
		now = mergeWords(was!.description as string, fields.description as string, now);
	return now;
}
/** Has the device take a while over each write, in which it is asked for something again and again. */
function slowDevice(times: number | (() => number)) {
	const { rows } = local;
	const get = rows.bulkGet.bind(rows) as unknown as (keys: unknown[]) => Promise<never>;
	return vi.spyOn(rows, 'bulkGet').mockImplementation((async (keys: unknown[]) => {
		for (let i = typeof times === 'number' ? times : times(); i > 0; i--) await rows.count();
		return get(keys);
	}) as never);
}

it('what is typed while the edit before is being written is a change to that, and said once', async () => {
	const writes = slowDevice(100);
	void type('Dawn in teh');
	await vi.waitFor(() => expect(writes).toHaveBeenCalled(), { interval: 1 });
	void type('Dawn in the north');
	void type('Dawn in the north wind');
	await vi.waitFor(async () =>
		expect((await waiting()).at(-1)?.[1]).toBe('Dawn in the north wind')
	);
	expect(await waiting()).toEqual([['Dawn', 'Dawn in the north wind']]);
	await flush();
	expect(onServer()).toBe('Dawn in the north wind');
});

it('one person’s words come out as typed, however slow the device and the connection are', async () => {
	let n = 7;
	const random = (most: number) => (n = (n * 48271) % 2147483647) % most;
	const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
	slowDevice(() => random(40));
	let text = 'Dawn';
	for (let i = 0; i < 120; i++) {
		const words = text.split(' ');
		const at = random(words.length + 1);
		words.splice(at, random(3) ? 0 : 1, ...(random(4) ? [`w${i}`] : []));
		text = words.join(' ').trim() || 'Dusk';
		void type(text);
		net = (['on', 'on', 'off', 'no answer'] as const)[random(4)];
		if (!random(3)) void flush();
		if (!random(3)) await pause(random(4));
	}
	net = 'on';
	await vi.waitFor(async () => {
		await flush();
		expect(onServer()).toBe(text);
		expect(await local.outbox.count()).toBe(0);
	});
});

it('typing with no connection leaves one edit, however often sending is tried', async () => {
	net = 'off';
	for (let i = 0; i < 12; i++) {
		void type(`Dawn ${'and on '.repeat(i)}`.trim());
		await flush();
	}
	// One that went out as the connection was lost, and one for all that was typed since.
	await vi.waitFor(async () => expect((await waiting()).length).toBeLessThanOrEqual(2));
	net = 'on';
	await flush();
	expect(onServer()).toBe(`Dawn ${'and on '.repeat(11)}`.trim());
});
