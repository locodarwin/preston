// The server's sync epoch, which says that it was restored from a backup, through the
// engine with a stand-in for IndexedDB.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let epoch = 'one';

vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		GET: async (path: string, { params }: { params: { query?: { epoch?: string } } }) => {
			if (path.endsWith('/bootstrap')) return { seq: 0, epoch, rows: [] };
			if (params.query?.epoch !== epoch) throw new ApiError('gone', 'Start again.', 410);
			return { seq: 0, more: false, changes: [] };
		},
		POST: async () => ({ notebook: 'open', members: true, behind: false, closed: [] })
	}
}));

const { ApiError } = await import('../api/client');
const { engine } = await import('./engine.svelte');
const { wipeLocal } = await import('./db');

const ws = 'w1';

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
	await wipeLocal();
	engine.user = 'ada';
});
afterEach(() => {
	engine.stop();
	vi.unstubAllGlobals();
});

it('goes with the rows that came with it, also once the app is opened again', async () => {
	await engine.start([ws]);
	expect(engine.replica(ws)!.epoch).toBe('one');

	engine.stop();
	await engine.start([ws]);
	expect(engine.replica(ws)!.epoch).toBe('one');

	epoch = 'two';
	await engine.pull(ws);
	expect(engine.replica(ws)!.epoch).toBe('two');
});
