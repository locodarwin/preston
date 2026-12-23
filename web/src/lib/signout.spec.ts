// Ways out of this device with something typed a moment ago, which no timer has
// saved yet: IndexedDB and the server are stand-ins.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Op } from './sync/replica.svelte';

let pushed: Op[] = [];
let offline = false;
let slow = 0;

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('./api/client', async (actual) => {
	const real = await actual<typeof import('./api/client')>();
	const reach = async () => {
		if (slow) await new Promise((r) => setTimeout(r, slow));
		if (offline) throw new real.ApiError('network', 'No network.', 0);
	};
	return {
		...real,
		call: (p: Promise<unknown>) => p,
		api: {
			GET: async (path: string) => {
				await reach();
				if (path.endsWith('/bootstrap')) return { seq: 0, epoch: 'e', rows: [] };
				return { seq: 0, more: false, changes: [] };
			},
			POST: async (_: string, { body }: { body?: { ops: Op[] } }) => {
				await reach();
				pushed.push(...(body?.ops ?? []));
				return { results: body?.ops.map((op) => ({ opId: op.opId, status: 'applied' })) };
			}
		}
	};
});

const { engine } = await import('./sync/engine.svelte');
const { wipeLocal } = await import('./sync/db');
const { openBook } = await import('./sync/openBooks.svelte');
const { sendTyping } = await import('./sync/sendTyping');
const { session } = await import('./session.svelte');
const { heldFor } = await import('./sync/held');
const { notSentBeforeDeleting, sessionEnded, warnOfUnsent } = await import('./signout');
const { recoveredFor, textOf } = await import('./recovered/store');
const { toasts } = await import('./toasts.svelte');

const ws = 'w1';
/** A field with letters typed and not saved, as an editor has them. */
function typing(title: string, leaving = false) {
	let waiting = true;
	return openBook({
		leaving,
		save: () => {
			if (waiting) void engine.mutate(ws, 'page', 'p1', { title });
			waiting = false;
		}
	});
}
const said = () => toasts.items.map((t) => t.message);
let close = () => {};

beforeEach(async () => {
	const kept = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => void kept.set(k, v),
		removeItem: (k: string) => void kept.delete(k)
	});
	vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
	vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
	vi.stubGlobal(
		'WebSocket',
		class {
			static OPEN = 1;
			readyState = 0;
			close() {}
		}
	);
	await wipeLocal();
	for (const t of [...toasts.items]) toasts.dismiss(t.id);
	pushed = [];
	offline = false;
	slow = 0;
	engine.user = 'ada';
	await engine.start([ws]);
});
afterEach(() => {
	close();
	engine.stop();
	vi.unstubAllGlobals();
});

describe('signing out right after typing', () => {
	it('sends the last words, and says nothing', async () => {
		close = typing('The harbor');
		expect(await warnOfUnsent(() => {})).toBe(false);
		expect(pushed.map((op) => op.fields.title)).toEqual(['The harbor']);
		expect(said()).toEqual([]);
	});

	it('warns when they could not be sent, a field still being written in too', async () => {
		offline = true;
		close = typing('The harbor', true);
		expect(await warnOfUnsent(() => {})).toBe(true);
		expect(said()).toEqual(['1 change not sent yet. Signing out here deletes it.']);
	});

	it('warns when the server wants a newer app and takes nothing', async () => {
		engine.updateRequired = true;
		close = typing('The harbor');
		expect(await warnOfUnsent(() => {}, { say: notSentBeforeDeleting })).toBe(true);
		expect(said()[0]).toMatch(/^1 change not sent yet\. Deleting your account loses it/);
		engine.updateRequired = false;
	});
});

it('a session that ends keeps the last words for the next sign-in', async () => {
	offline = true;
	session.user = { id: 'ada' } as typeof session.user;
	close = typing('The harbor');
	await sessionEnded();
	expect(heldFor('ada').map((e) => e.op.fields.title)).toEqual(['The harbor']);
});

it('a library this person is taken out of leaves the last words in Recovered text', async () => {
	offline = true;
	close = typing('The harbor');
	await engine.setLibraries([]);
	const kept = await recoveredFor('ada');
	expect(kept.map(textOf)).toEqual(['The harbor']);
});

it('a history waits only so long for what was typed to go', async () => {
	slow = 300;
	close = typing('The harbor');
	const from = performance.now();
	await sendTyping(30);
	expect(performance.now() - from).toBeLessThan(200);
	expect(pushed).toEqual([]);
	await vi.waitFor(() => expect(pushed).toHaveLength(1));
});
