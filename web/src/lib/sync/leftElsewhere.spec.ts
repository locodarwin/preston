// What another window of this device made and did not send, for it was closed: this one does.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SYNC_SCHEMA } from './entities';
import type { Entry } from './journal';
import type { Op } from './replica.svelte';
import { journalIn, testStorage } from './testStorage';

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

const ws = 'w1';
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let kept: Map<string, string>;
/** The page's own events, as the journal of another window is heard of by one. */
let page: EventTarget;

beforeEach(async () => {
	page = new EventTarget();
	vi.stubGlobal('window', page);
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	kept = new Map();
	vi.stubGlobal('localStorage', testStorage(kept));
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	[offline, pushed, seq] = [false, [], 0];
	engine.user = 'ada';
	await engine.start([ws]);
	await engine.flush();
	await wait(100);
});
afterEach(async () => {
	engine.stop();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	await wipeLocal();
});

const made = (id: string): Op => ({
	...{ opId: `op-${id}`, entity: 'note', id, hlc: `${Date.now()}-0000-other` },
	fields: { title: id }
});
const sent = () => pushed.map((op) => op.id);
const others = (id: string, user = 'ada') => ({ ws, op: made(id), schema: SYNC_SCHEMA, user });
/** An entry of another window's journal, of a note made there. */
const entry = (id: string, by?: string, user = 'ada'): Entry => {
	const op = made(id);
	const row = { entity: op.entity, id, values: op.fields, clocks: { title: op.hlc } };
	return { ...{ key: id, ws, ops: [op], rows: [{ ...row, made: true }], user, by }, schema: 1 };
};
/** Another window writes: every other one hears of it. */
const says = (key: string, newValue: string) =>
	page.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
const write = (...list: Entry[]) => {
	for (const e of list) {
		kept.set(`preston.journal/${e.key}`, JSON.stringify(e));
		says(`preston.journal/${e.key}`, JSON.stringify(e));
	}
};
const inJournal = () => journalIn(kept).map((e) => e.key);
/** Plain HTTP on a network address, where the browser has no locks. */
const noLocks = () => vi.stubGlobal('navigator', { onLine: true });

for (const has of ['locks', 'no locks'])
	it(`sends what a window left as it closed, in the order made, and shows it (${has})`, async () => {
		if (has === 'no locks') noLocks();
		await local.outbox.add(others('first'));
		write(entry('second', ''), entry('hers', '', 'ben'), entry('third', ''));
		says('preston.left', '1');
		await vi.waitFor(() => expect(sent()).toEqual(['first', 'second', 'third']), 2000);
		expect(engine.replica(ws)?.get('note', 'third')?.values.title).toBe('third');
		// Someone else's stay where they are.
		expect(inJournal()).toEqual(['hers']);
		expect(await local.outbox.count()).toBe(0);
		await vi.waitFor(() => expect(engine.pending).toBe(0));
	});

it('leaves an edit to the window that made it for longer than typing waits, and then sends it', async () => {
	await local.outbox.bulkAdd([others('hers', 'ben'), others('one')]);
	await wait(3000);
	await local.outbox.add(others('two'));
	await wait(3000);
	expect(sent()).toEqual([]);
	await vi.waitFor(() => expect(sent()).toEqual(['one', 'two']), 4000);
	expect(await local.outbox.count()).toBe(1);
}, 15_000);

it('takes nothing out of the hands of a window that is only slow, until it has crashed', async () => {
	let crash = () => {};
	const alive = new Promise<void>((done) => (crash = done));
	void navigator.locks.request('preston-window/slow', () => alive);
	write(entry('one', 'slow'), entry('two', 'slow'));
	await wait(9000);
	expect(inJournal()).toEqual(['one', 'two']);
	expect(sent()).toEqual([]);
	// It gets to write the first.
	kept.delete('preston.journal/one');
	crash();
	await vi.waitFor(() => expect(sent()).toEqual(['two']), 2000);
	expect(inJournal()).toEqual([]);
}, 15_000);

it('takes nothing out of the hands of a window when it can not tell whether that is there', async () => {
	noLocks();
	write(entry('one', 'slow'));
	await wait(9000);
	expect(inJournal()).toEqual(['one']);
	expect(sent()).toEqual([]);
	// The next window that opens has it, as before.
	engine.stop();
	await engine.start([ws]);
	await vi.waitFor(() => expect(sent()).toEqual(['one']), 2000);
}, 15_000);

it('takes what a window of a version before leaves in the one list that had, and none of the rest', async () => {
	const list = [entry('one', 'old'), entry('two', '')];
	kept.set('preston.journal', JSON.stringify(list));
	says('preston.journal', JSON.stringify(list));
	await vi.waitFor(() => expect(sent()).toEqual(['two']), 2000);
	const left = () => JSON.parse(kept.get('preston.journal') ?? '[]') as Entry[];
	await vi.waitFor(() => expect(left().map((e) => e.key)).toEqual(['one']));
	expect(inJournal()).toEqual([]);
});

it('sends it when the connection is back, and does not try all the time meanwhile', async () => {
	offline = true;
	const { api } = await import('../api/client');
	const post = vi.spyOn(api, 'POST');
	write(entry('one', ''));
	says('preston.left', '1');
	await wait(4000);
	const tries = post.mock.calls.length;
	expect(tries).toBeGreaterThan(0);
	expect(tries).toBeLessThan(6);
	expect(engine.replica(ws)?.get('note', 'one')).toBeDefined();
	offline = false;
	await vi.waitFor(() => expect(sent()).toEqual(['one']), 8000);
}, 15_000);

it('hands on what it has not sent as its page goes, with what is typed last', async () => {
	offline = true;
	const said: string[] = [];
	const { setItem } = localStorage;
	vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
		if (k === 'preston.left') said.push(v);
		setItem(k, v);
	});
	const bys = () => journalIn(kept).map((e) => [e.key, e.by]);
	void engine.mutate(ws, 'note', 'n1', { title: 'One', sort_key: 'a0' });
	const [[key, me]] = bys();
	expect(me).toBeTruthy();
	page.dispatchEvent(new Event('pagehide'));
	expect(bys()).toEqual([[key, '']]);
	expect(said).toHaveLength(1);
	void engine.mutate(ws, 'note', 'n2', { title: 'Two', sort_key: 'a1' });
	expect(bys().map(([, by]) => by)).toEqual(['', '']);
	expect(said).toHaveLength(2);
	// A page the browser had put away comes back, with its edits in its own hands.
	page.dispatchEvent(new Event('pageshow'));
	expect(bys().map(([, by]) => by)).toEqual([me, me]);
	expect(kept.has('preston.left')).toBe(false);
});

it('takes nothing that another window leaves while it goes itself, until it is back', async () => {
	noLocks();
	page.dispatchEvent(new Event('pagehide'));
	write(entry('one', ''));
	says('preston.left', '1');
	await wait(1000);
	expect(journalIn(kept).map((e) => [e.key, e.by])).toEqual([['one', '']]);
	expect(sent()).toEqual([]);
	page.dispatchEvent(new Event('pageshow'));
	await vi.waitFor(() => expect(sent()).toEqual(['one']), 2000);
	expect(inJournal()).toEqual([]);
});

it('says nothing as it goes with everything sent', async () => {
	const set = vi.spyOn(localStorage, 'setItem');
	page.dispatchEvent(new Event('pagehide'));
	expect(set).not.toHaveBeenCalled();
});
