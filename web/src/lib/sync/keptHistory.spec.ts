// The newest of the history of the notes opened lately, kept on the device.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Schemas } from '../api/client';

type Version = Schemas['NoteVersion'];
let online = true;
let versions: Version[] = [];
let role = 'editor';
let meanwhile = () => {};
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('../subnotebookRole', async (actual) => ({
	...(await actual<object>()),
	mayEdit: () => role === 'editor'
}));
vi.mock('../api/client', async (actual) => {
	const real = await actual<typeof import('../api/client')>();
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string) => {
				if (!online) throw new real.ApiError('network', 'No network.', 0);
				if (path === '/auth/state') return { epoch: 'e' };
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', rows: [] };
				if (path.endsWith('/versions')) {
					meanwhile();
					return versions;
				}
				return { seq: 0, more: false, changes: [] };
			},
			POST: async (_: string, { body }: { body: { ops: { opId: string }[] } }) => ({
				results: body.ops.map((op) => ({ opId: op.opId, status: 'applied' })),
				seq: 0
			})
		}
	};
});
const { engine } = await import('./engine.svelte');
const { local, wipeLocal } = await import('./db');
const { keepHistory, keptHistory, newest } = await import('./keptHistory');

const ws = 'w1';
const version = (n: number, body = `Text ${n}`): Version => ({
	id: `v${n}`,
	actorId: 'ada',
	actorName: 'Ada',
	body,
	at: new Date(n).toISOString()
});
const kept = async () => (await local.histories.toArray()).map((h) => h.note).sort();
const note = (id: string) =>
	engine.mutate(ws, 'note', id, {
		title: id,
		body: 'Some',
		subnotebook_id: 's',
		sort_key: 'a0'
	});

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
	[online, versions, role, meanwhile] = [true, [version(1)], 'editor', () => {}];
	engine.user = 'ada';
	await engine.start([ws]);
	await engine.mutate(ws, 'subnotebook', 's', { name: 'Harbor', sort_key: 'a0' });
	await note('n1');
});
afterEach(async () => {
	engine.stop();
	await wipeLocal();
	vi.unstubAllGlobals();
});

it('is the newest of a long one, and says that there is more', () => {
	const all = Array.from({ length: 40 }, (_, i) => version(40 - i));
	const some = newest(all);
	expect(some).toHaveLength(30);
	expect(some.at(-1)).toEqual({ ...all[29], more: true });
	expect(newest(all.slice(0, 30)).at(-1)!.more).toBeUndefined();
	const long = [version(2, 'x'.repeat(2_000_000)), version(1)];
	expect(newest(long)).toEqual([{ ...long[0], more: true }]);
});

it('is there with no connection, for the notes opened last', async () => {
	expect(await keepHistory(ws, 'n1')).toBe(true);
	online = false;
	expect((await keptHistory(ws, 'n1'))?.versions).toEqual([version(1)]);
	// Nothing new came, and what there is stays.
	expect(await keepHistory(ws, 'n1')).toBe(false);
	expect(await kept()).toEqual(['n1']);
	online = true;
	for (let i = 2; i <= 45; i++) {
		await note(`n${i}`);
		vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + i);
		await keepHistory(ws, `n${i}`);
	}
	const now = await kept();
	expect(now).toHaveLength(40);
	expect(now).not.toContain('n1');
	expect(now).toContain('n45');
});

it('goes with the right to read it, and at sign-out', async () => {
	await note('n2');
	await keepHistory(ws, 'n2');
	role = 'commenter';
	expect(await keptHistory(ws, 'n2')).toBeUndefined();
	expect(await keepHistory(ws, 'n2')).toBe(false);
	role = 'editor';
	expect(await keptHistory(ws, 'n2')).toBeDefined();
	// Signed out while it was on its way.
	meanwhile = () => engine.stop();
	await wipeLocal();
	await keepHistory(ws, 'n2');
	expect(await kept()).toEqual([]);
});
