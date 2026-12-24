// A recording outlives its page: what was put on the device is one file of its note after.
import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const { local, wipeLocal } = await import('../sync/db');
const { add, begin, finish } = await import('./store');
const { takeOver } = await import('./left');

const one = {
	id: '0196f2d4-0000-7000-8000-000000000001',
	ws: 'w1',
	user: 'ada',
	note: 'n1',
	name: 'Voice note.m4a',
	mime: 'audio/mp4;codecs=mp4a'
};
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const kept = async () => {
	const [p, ...more] = await local.pictures.toArray();
	expect(more).toEqual([]);
	return p && { ...p, bytes: await new Blob([p.bytes]).text() };
};
beforeEach(() => wipeLocal());

it('takes over what a closed page recorded, its pieces in order, for whoever recorded it', async () => {
	await begin(one);
	await add({ of: one.id, n: 1, ms: 4000, bytes: bytes('ld') });
	await add({ of: one.id, n: 0, ms: 2000, bytes: bytes('wor') });
	await takeOver('owen');
	expect(await kept()).toBeUndefined();
	await takeOver('ada');
	expect(await kept()).toMatchObject({
		id: one.id,
		user: 'ada',
		note: 'n1',
		mime: 'audio/mp4',
		bytes: 'world'
	});
	expect(await local.recordings.count()).toBe(0);
	expect(await local.pieces.count()).toBe(0);
});

it('leaves nothing of one that has no piece', async () => {
	await begin(one);
	expect(await finish(one)).toBe(false);
	expect(await local.recordings.count()).toBe(0);
	expect(await kept()).toBeUndefined();
});

it('goes with the copy at a sign-out, but for what is to stay', async () => {
	for (const [id, user] of [
		['a', 'ada'],
		['o', 'owen']
	]) {
		await begin({ ...one, id, user });
		await add({ of: id, n: 0, ms: 1, bytes: bytes(id) });
	}
	await wipeLocal((p) => p.user === 'owen');
	expect(await local.recordings.toCollection().primaryKeys()).toEqual(['o']);
	expect((await local.pieces.toArray()).map((p) => p.of)).toEqual(['o']);
});
