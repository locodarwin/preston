// A field is saved whole each half second while someone types in it. Of all those saves the
// last is sent, and not many of the others.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op, OpResult } from './replica.svelte';

let pushes: Op[][] = [];
let offline = false;
let answer: (op: Op) => Partial<OpResult> = () => ({ status: 'applied' });
let page: EventTarget & { visibilityState: string };
/** Holds a push on its way until this is called. */
let hold: Promise<void> | null = null;

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string) => {
				if (path === '/auth/state') return { epoch: 'e' };
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', rows: [] };
				return { seq: 0, more: false, changes: [] };
			},
			POST: async (_: string, { body }: { body: { ops: Op[] } }) => {
				if (offline) throw new real.ApiError('network', 'No network.', 0);
				pushes.push(body.ops);
				if (hold) await hold;
				return { results: body.ops.map((op) => ({ opId: op.opId, ...answer(op) })) };
			}
		}
	};
});

const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { setFieldValue, setNoteTitle } = await import('./notes');
const { recoveredDB, recoveredFor, textOf } = await import('../recovered/store');
const { readFresh } = await import('../recovered/read');

const ws = 'w1';
const LONG = 'The tide was out. '.repeat(500);
const unsent = async () => (await engine.unsent()).map((p) => p.op);
const values = (ops: Op[]) => ops.map((op) => op.fields.value ?? op.fields.title);
/** Saves a field as it stands, again and again. */
async function type(from: number, to: number) {
	for (let i = from; i < to; i++) await setFieldValue(ws, 'f', `${LONG}${i}`, { typing: true });
}

beforeEach(async () => {
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	const kept = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => void kept.set(k, v),
		removeItem: (k: string) => void kept.delete(k)
	});
	vi.stubGlobal(
		'WebSocket',
		class {
			close() {}
		}
	);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	vi.stubGlobal('document', page);
	await wipeLocal();
	await recoveredDB.texts.clear();
	offline = false;
	hold = null;
	answer = () => ({ status: 'applied' });
	engine.user = 'ada';
	await engine.start([ws]);
	await engine.mutate(ws, 'note', 'p', { title: 'Boats', sort_key: 'a0' });
	await engine.mutate(ws, 'note_field', 'f', { note_id: 'p', name: 'Log', value: 'Before' });
	await engine.unsent();
	await engine.flush();
	// They have set a timer to send them, which goes first.
	await new Promise((go) => setTimeout(go, 100));
	pushes = [];
});
afterEach(() => {
	engine.stop();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('a long field typed in for a while', () => {
	it('waits as one edit with no connection, and one undo takes it back', async () => {
		offline = true;
		await type(0, 40);
		expect(values(await unsent())).toEqual([`${LONG}39`]);
		expect((await local.rows.get([ws, 'note_field', 'f']))?.values.value).toBe(`${LONG}39`);
		expect(await engine.undo()).toBe(true);
		expect(engine.replica(ws)!.get('note_field', 'f')?.values.value).toBe('Before');
		expect(values(await unsent()).at(-1)).toBe('Before');
	});

	it('leaves every other edit where it was, those of the same field too', async () => {
		offline = true;
		await type(0, 3);
		await setNoteTitle(ws, 'p', 'Nets', { typing: true });
		await type(3, 5);
		await setFieldValue(ws, 'f', 'Put here by a button');
		await type(5, 7);
		await engine.mutate(ws, 'note', 'p', { aliases: ['Hull'] }, { typing: true });
		await engine.mutate(ws, 'note', 'p', { aliases: ['Hull', 'Keel'] }, { typing: true });
		expect(values(await unsent()).filter(Boolean)).toEqual([
			...[`${LONG}2`, 'Nets', `${LONG}4`, 'Put here by a button', `${LONG}6`]
		]);
		expect((await unsent()).filter((op) => op.fields.aliases)).toHaveLength(2);
	});

	it('is sent when they pause or leave it, and now and then while they type', async () => {
		let now = Date.now();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now });
		const pass = async (ms: number) => {
			for (const until = now + ms; now < until; now += 50) {
				await vi.advanceTimersByTimeAsync(50);
				// IndexedDB takes a few turns for each thing asked of it.
				for (let i = 0; i < 15; i++) await new Promise((go) => setImmediate(go));
			}
		};
		for (let i = 0; i < 24; i++) {
			await type(i, i + 1);
			await pass(500);
		}
		expect(pushes.length).toBeGreaterThanOrEqual(2);
		expect(pushes.length).toBeLessThanOrEqual(3);
		await pass(1200);
		expect(values(pushes.at(-1)!)).toEqual([`${LONG}23`]);
		const before = pushes.length;
		await type(24, 25);
		engine.typed();
		await pass(300);
		expect(values(pushes.slice(before).flat())).toEqual([`${LONG}24`]);
	});

	it('keeps the save before when there is no room for the next', async () => {
		offline = true;
		vi.spyOn(local, 'transaction').mockRejectedValue(new Error('No room.'));
		await type(0, 1);
		const { setItem } = localStorage;
		localStorage.setItem = () => {
			throw new Error('No room.');
		};
		void type(1, 2);
		await new Promise((go) => setTimeout(go, 50));
		localStorage.setItem = setItem;
		// What a page that dies now leaves.
		const { unfinished } = await import('./journal');
		expect(values(unfinished().flatMap((w) => w.ops))).toContain(`${LONG}0`);
	});

	it('is sent at once when the app is put aside', async () => {
		await type(0, 1);
		await new Promise((go) => setTimeout(go, 200));
		expect(pushes).toEqual([]);
		page.visibilityState = 'hidden';
		page.dispatchEvent(new Event('visibilitychange'));
		await new Promise((go) => setTimeout(go, 200));
		expect(values(pushes.flat())).toEqual([`${LONG}0`]);
	});

	it('keeps the last of it when it changes while an earlier save is on its way', async () => {
		let go = () => {};
		hold = new Promise((done) => (go = done));
		await type(0, 1);
		const sending = engine.flush();
		await vi.waitFor(() => expect(pushes).toHaveLength(1));
		await type(1, 4);
		await engine.lastWords();
		go();
		hold = null;
		await sending;
		await engine.flush();
		expect(values(pushes.flat()).at(-1)).toBe(`${LONG}3`);
		expect(await unsent()).toEqual([]);
	});

	it.each([
		['before any of it was sent', false],
		['with an earlier save on its way', true]
	])('is in Recovered text as it was last when refused %s', async (_, isOnItsWay) => {
		let go = () => {};
		let sending: Promise<void> | undefined;
		answer = () => ({
			...{ status: 'rejected', message: 'Locked.' },
			row: {
				...{ entity: 'note_field', id: 'f', fields: { value: 'Before' } },
				clocks: { value: '1' }
			}
		});
		if (isOnItsWay) {
			hold = new Promise((done) => (go = done));
			await type(0, 1);
			sending = engine.flush();
			await vi.waitFor(() => expect(pushes).toHaveLength(1));
		}
		await type(1, 5);
		await engine.lastWords();
		go();
		hold = null;
		await sending;
		await engine.flush();
		await engine.kept();
		await readFresh('ada');
		expect((await recoveredFor('ada')).map(textOf)).toContain(`${LONG}4`);
		expect(await unsent()).toEqual([]);
		expect(engine.replica(ws)!.get('note_field', 'f')?.values.value).toBe('Before');
	});
});
