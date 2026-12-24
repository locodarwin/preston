// A device with room for some edits and not for others: what fits is kept, in an order that
// holds, and the person is told once.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Op } from './replica.svelte';

let offline = false;
let pushed: Op[] = [];
let seq = 0;
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	const reach = () => {
		if (offline) throw new real.ApiError('network', 'No network.', 0);
	};
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string) => {
				reach();
				if (path === '/auth/state') return { epoch: 'e' };
				if (path.endsWith('/bootstrap')) return { seq, epoch: 'e', rows: [] };
				return { seq, more: false, changes: [] };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				reach();
				pushed.push(...body.ops);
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
const { toasts } = await import('../toasts.svelte');

const ws = 'w1';
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
/** The longest that each takes. */
let room = { idb: Infinity, journal: Infinity };
let kept: Map<string, string>;
const full = () => new DOMException('No room.', 'QuotaExceededError');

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
	kept = new Map();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => {
			if (v.length > room.journal) throw full();
			kept.set(k, v);
		},
		removeItem: (k: string) => void kept.delete(k)
	});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	const put = local.rows.bulkPut.bind(local.rows);
	vi.spyOn(local.rows, 'bulkPut').mockImplementation(((rows: unknown[]) =>
		rows.length && JSON.stringify(rows).length > room.idb
			? Promise.reject(full())
			: put(rows as never)) as never);
	[room, offline, pushed, seq] = [{ idb: Infinity, journal: Infinity }, false, [], 0];
	engine.user = 'ada';
	await engine.start([ws]);
	await engine.mutate(ws, 'note', 'p', { title: 'Boats', sort_key: 'a0' });
	await engine.flush();
	await wait(100);
});
afterEach(async () => {
	engine.stop();
	for (const t of [...toasts.items]) toasts.dismiss(t.id);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	await wipeLocal();
});

const note = (id: string, title: string, more = {}) =>
	void engine.mutate(ws, 'note', id, { title, sort_key: 'a1', ...more });
const stored = async (id: string) => (await local.rows.get([ws, 'note', id]))?.values.title;
const waiting = async () => (await local.outbox.orderBy('n').toArray()).map((p) => p.op.id);
const journaled = () =>
	(JSON.parse(kept.get('preston.journal') ?? '[]') as { ops: Op[] }[]).flatMap((e) =>
		e.ops.map((op) => op.id)
	);

it('keeps the small edits after a large one that has no room', async () => {
	offline = true;
	room = { idb: 20_000, journal: 20_000 };
	note('big', 'x'.repeat(30_000));
	for (let i = 0; i < 4; i++) note(`s${i}`, `small ${i}`);
	await wait(300);
	expect(await stored('s0')).toBe('small 0');
	expect(await waiting()).toEqual(['s0', 's1', 's2', 's3']);
	expect(await stored('big')).toBeUndefined();
	expect(engine.pending).toBe(5);
	// Once there is room it is all there, and all of it is sent.
	room = { idb: Infinity, journal: Infinity };
	offline = false;
	note('last', 'Last');
	await vi.waitFor(async () => expect(await local.outbox.count()).toBe(0), 3000);
	await vi.waitFor(async () => expect(await stored('big')).toHaveLength(30_000), 3000);
	const sent = pushed.map((op) => op.id).filter((id) => id !== 'p');
	expect(sent.sort()).toEqual(['big', 'last', 's0', 's1', 's2', 's3']);
	await vi.waitFor(() => expect(engine.pending).toBe(0));
	expect(toasts.items).toEqual([]);
});

it('keeps them in the other place where IndexedDB takes nothing at all', async () => {
	offline = true;
	room = { idb: 0, journal: 5000 };
	note('big', 'x'.repeat(30_000));
	for (let i = 0; i < 3; i++) note(`s${i}`, `small ${i}`);
	await wait(300);
	expect(journaled()).toEqual(['s0', 's1', 's2']);
});

it('does not put what builds on the large one before it', async () => {
	offline = true;
	room = { idb: 20_000, journal: 20_000 };
	note('big', 'x'.repeat(30_000));
	note('under', 'Under it', { parent_id: 'big' });
	void engine.mutate(ws, 'note', 'big', { sort_key: 'a5' });
	void engine.mutate(ws, 'note_update', 'u1', { note_id: 'p', data: 'x'.repeat(30_000) });
	void engine.mutate(ws, 'note_update', 'u2', { note_id: 'p', data: 'small' });
	note('else', 'Something else');
	await wait(300);
	expect(await waiting()).toEqual(['else']);
	expect(journaled()).toEqual([]);
	room = { idb: Infinity, journal: Infinity };
	offline = false;
	note('last', 'Last');
	await vi.waitFor(() => expect(pushed.map((op) => op.id)).toContain('last'), 3000);
	const sent = pushed.map((op) => op.id).filter((id) => !['p', 'else', 'last'].includes(id));
	expect(sent).toEqual(['big', 'under', 'big', 'u1', 'u2']);
});

it('says once that there is no room, however often someone pauses', async () => {
	room = { idb: 0, journal: 10 };
	const said: string[] = [];
	let last = '';
	const look = setInterval(() => {
		const now = toasts.items.map((t) => t.message.slice(0, 30)).join();
		if (now !== last) said.push((last = now));
	}, 10);
	for (let i = 0; i < 3; i++) {
		void engine.mutate(ws, 'note', 'p', { title: `Boats ${i}` });
		await wait(700);
	}
	expect(said).toHaveLength(1);
	expect(said[0]).toContain('This device can’t keep');
	// And takes it back once something is kept again.
	room = { idb: Infinity, journal: Infinity };
	void engine.mutate(ws, 'note', 'p', { title: 'Boats again' });
	await vi.waitFor(() => expect(said.at(-1)).toBe(''), 3000);
	expect(said).toHaveLength(2);
	clearInterval(look);
}, 10_000);
