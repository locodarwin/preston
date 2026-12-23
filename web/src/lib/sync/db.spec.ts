// The copy on this device as an earlier version of Preston left it.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('a picture that waited before it was known whose it is, is that of whose copy this is', async () => {
	vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'preston.owner' ? 'ada' : null) });
	const before = new Dexie('preston');
	before.version(1).stores({
		rows: '[ws+entity+id], ws',
		meta: 'ws',
		outbox: '++n, ws',
		written: '[ws+note], ws',
		pictures: 'id, ws'
	});
	await before.table('pictures').add({ id: 'p1', ws: 'w1', file: 'f1', subnotebook: 's1' });
	await before.table('pictures').add({ id: 'p2', ws: 'w1', file: '', subnotebook: '', note: 'n1' });
	before.close();
	const { picturesHere } = await import('./db');
	expect(await picturesHere()).toEqual([
		{ id: 'p1', ws: 'w1', user: 'ada', note: '' },
		{ id: 'p2', ws: 'w1', user: 'ada', note: 'n1' }
	]);
	expect(await picturesHere('w1', 'ned')).toEqual([]);
});
