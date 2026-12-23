import { afterEach, describe, expect, it, vi } from 'vitest';
import { madeAt, timedUuid, uuid } from './uuid';

describe('uuid', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('makes version 4 UUIDs without crypto.randomUUID', () => {
		vi.stubGlobal('crypto', {
			getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto)
		});
		const ids = new Set(Array.from({ length: 100 }, uuid));
		expect(ids.size).toBe(100);
		for (const id of ids) {
			expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		}
	});

	it('makes ones that say when they were made, in order', () => {
		const at = Date.UTC(2026, 11, 23, 7, 30);
		const ids = [at, at + 1, at + 70_000].map((t) => timedUuid(t));
		expect(ids.map(madeAt)).toEqual([at, at + 1, at + 70_000]);
		expect([...ids].sort()).toEqual(ids);
		expect(timedUuid(at)).not.toBe(ids[0]);
		// Another kind does not say.
		expect([uuid(), '', 'p1'].map(madeAt)).toEqual([null, null, null]);
	});
});
