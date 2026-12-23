// What the server is asked of the rows it did not send, and what is made of its answer.
import { beforeEach, expect, it, vi } from 'vitest';
import type { Row } from '../sync/replica.svelte';

let bodies: { epoch: string; seq: number; rows: { id: string; clocks: string[] }[] }[] = [];
let answer: (n: number) => object = () => ({});

vi.mock('../api/client', async (actual) => ({
	...(await actual<typeof import('../api/client')>()),
	call: (p: Promise<unknown>) => p,
	api: {
		POST: async (_: string, { body }: { body: (typeof bodies)[0] }) => {
			bodies.push(body);
			const open = { notebook: 'open', members: true, behind: false, closed: [] };
			return { ...open, ...answer(bodies.length) };
		}
	}
}));

const { ApiError } = await import('../api/client');
const { askHeld } = await import('./held');

const row = (id: string): Row => ({
	entity: 'note',
	id,
	values: {},
	clocks: { title: '1-0-a', body: '1-0-a', deleted_at: '2-0-b' }
});

beforeEach(() => {
	bodies = [];
	answer = () => ({});
});

it('asks in lots the server takes, naming each clock once, and puts the answers together', async () => {
	answer = (n) => ({ closed: [`c${n}`] });
	const held = await askHeld(
		'w1',
		'e',
		7,
		Array.from({ length: 4001 }, (_, i) => row(`${i}`))
	);
	expect(bodies.map((b) => b.rows.length)).toEqual([2000, 2000, 1]);
	expect(bodies[0]).toMatchObject({ epoch: 'e', seq: 7 });
	expect(bodies[0].rows[0].clocks).toEqual(['1-0-a', '2-0-b']);
	expect([...held!.closed]).toEqual(['c1', 'c2', 'c3']);
});

it('asks once with nothing to ask about, for the rest of the answer', async () => {
	answer = () => ({ behind: true, since: '2026-12-23T10:00:00Z' });
	const held = await askHeld('w1', 'e', 7, []);
	expect(bodies).toHaveLength(1);
	expect(held).toMatchObject({ behind: true, members: true });
	// A device's clock may be a day off.
	expect(held!.since).toBe(Date.parse('2026-12-22T10:00:00Z'));
});

it('has nothing to go by from a server that is too old to say, and fails with no answer', async () => {
	answer = () => {
		throw new ApiError('not_found', 'No such address.', 404);
	};
	expect(await askHeld('w1', 'e', 7, [])).toBe(null);
	answer = () => {
		throw new ApiError('network', 'No network.', 0);
	};
	await expect(askHeld('w1', 'e', 7, [])).rejects.toThrow('No network.');
});
