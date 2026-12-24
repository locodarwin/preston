// Whole copies asked for while changes come. One that is older than what is here would look
// like a server restored from a backup.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The title of the one note, and the change number, as the server has them. */
let server = { seq: 10, title: 'Shed' };
/** Holds the next copy up after the server has read it. */
let held: Promise<void> | undefined;
let copies = 0;
/** Refuses the next pull, as when what this person may see has changed. */
let isReset = false;

const row = ({ seq, title }: typeof server) => ({
	...{ entity: 'note', id: 's', seq },
	...{ fields: { title, subnotebook_id: 'p' }, clocks: { title: `${seq}`, subnotebook_id: '1' } }
});
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../api/client', async (actual) => {
	const client = await actual<typeof import('../api/client')>();
	return {
		...client,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (
				path: string,
				{ params }: { params: { query: { epoch?: string; after?: number } } }
			) => {
				const now = { ...server };
				if (path.endsWith('/bootstrap')) {
					copies++;
					const wait = held;
					held = undefined;
					await wait;
					return { seq: now.seq, epoch: 'e', subnotebooks: {}, rows: [row(now)] };
				}
				if (isReset || !params.query.epoch) {
					isReset = false;
					throw new client.ApiError('gone', 'Start again.', 410);
				}
				const isNew = now.seq > (params.query.after ?? 0);
				return { seq: now.seq, more: false, changes: isNew ? [row(now)] : [] };
			},
			POST: async () => ({
				notebook: 'open',
				members: true,
				subnotebooks: {},
				closed: [],
				restores: []
			})
		}
	};
});
const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { toasts } = await import('../toasts.svelte');

const ws = 'w1';
const title = () => engine.replica(ws)!.get('note', 's')?.values.title;
const said = () => toasts.items.filter((t) => t.message.includes('restored from'));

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
	[server, held, copies, isReset] = [{ seq: 10, title: 'Shed' }, undefined, 0, false];
	engine.user = 'ada';
	await engine.start([ws]);
});
afterEach(async () => {
	engine.stop();
	for (const t of [...toasts.items]) toasts.dismiss(t.id);
	vi.unstubAllGlobals();
	await wipeLocal();
});

it('never has two copies on their way, whoever asks for them, so none is older than what is here', async () => {
	engine.stop();
	await wipeLocal();
	copies = 0;
	let arrive = () => {};
	held = new Promise((done) => (arrive = done));
	const starts = engine.start([ws]);
	// The notebooks this person is in change while the first copy is on its way.
	const again = engine.setNotebooks([ws]);
	await vi.waitFor(() => expect(copies).toBe(1));
	await new Promise((done) => setTimeout(done, 100));
	expect(copies).toBe(1);
	// Someone else writes, and that is asked for before the copy is here.
	server = { seq: 12, title: 'Harbor' };
	const pulled = engine.pull(ws);
	arrive();
	await Promise.all([starts, again, pulled]);
	expect(title()).toBe('Harbor');
	expect((await local.meta.get(ws))?.seq).toBe(12);
	expect((await local.rows.get([ws, 'note', 's']))?.values.title).toBe('Harbor');
	expect(said()).toEqual([]);
});

it('takes a change that comes while the copy is made again, and tells of no restore', async () => {
	let arrive = () => {};
	held = new Promise((done) => (arrive = done));
	isReset = true;
	const slow = engine.pull(ws);
	await vi.waitFor(() => expect(copies).toBe(2));
	server = { seq: 12, title: 'Harbor' };
	const next = engine.pull(ws);
	arrive();
	await Promise.all([slow, next]);
	expect(title()).toBe('Harbor');
	expect((await local.meta.get(ws))?.seq).toBe(12);
	expect(said()).toEqual([]);
});

it('is brought up to date after signing in again while the first copy was on its way', async () => {
	engine.stop();
	await wipeLocal();
	copies = 0;
	const hold = () => {
		let arrive = () => {};
		held = new Promise((done) => (arrive = done));
		return arrive;
	};
	const first = hold();
	void engine.start([ws]);
	await vi.waitFor(() => expect(copies).toBe(1));
	void engine.pull(ws);
	engine.stop();
	const arrive = hold();
	void engine.start([ws]);
	await vi.waitFor(() => expect(copies).toBe(2));
	// What the first start had still to ask for comes before the second one's copy.
	server = { seq: 12, title: 'Harbor' };
	first();
	await vi.waitFor(() => expect(title()).toBe('Harbor'));
	arrive();
	await vi.waitFor(async () => {
		expect(title()).toBe('Harbor');
		expect((await local.meta.get(ws))?.seq).toBe(12);
		expect((await local.rows.get([ws, 'note', 's']))?.values.title).toBe('Harbor');
	});
	// It would be told a while after.
	await new Promise((done) => setTimeout(done, 400));
	expect(said()).toEqual([]);
	expect(title()).toBe('Harbor');
});

it('still tells of a database put back by hand, which has a lower number', async () => {
	server = { seq: 12, title: 'Harbor' };
	await engine.pull(ws);
	server = { seq: 11, title: 'Shed' };
	isReset = true;
	await engine.pull(ws);
	expect(title()).toBe('Shed');
	await vi.waitFor(() => expect(said()).toHaveLength(1), 2000);
});
