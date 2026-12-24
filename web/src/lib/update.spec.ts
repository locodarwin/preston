import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLAIM } from './appCache';
import { toasts } from './toasts.svelte';
import { CHECK_MS, UPDATE_MESSAGES, Updates, watchUpdates, type UpdateEnv } from './update.svelte';

afterEach(() => {
	for (const t of toasts.items) toasts.dismiss(t.id);
});

describe('the update offer', () => {
	it('stays until acted on, and only the one about stopped sync cannot be closed', () => {
		vi.useFakeTimers();
		const u = new Updates();
		u.reload = vi.fn();
		u.offer('deployed');
		u.offer('deployed');
		expect(toasts.items).toHaveLength(1);
		expect(toasts.items[0]).toMatchObject({
			message: UPDATE_MESSAGES.deployed,
			sticky: true,
			closable: true
		});
		vi.advanceTimersByTime(10 * 60_000);
		expect(toasts.items).toHaveLength(1);

		u.offer('required');
		expect(toasts.items).toHaveLength(1);
		expect(toasts.items[0]).toMatchObject({ message: UPDATE_MESSAGES.required, closable: false });
		u.offer('deployed');
		expect(toasts.items[0].message).toBe(UPDATE_MESSAGES.required);

		toasts.items[0].action?.run();
		expect(u.reload).toHaveBeenCalledOnce();
		vi.useRealTimers();
	});
});

/** What asks the server, where a service worker does. */
const never = () => Promise.reject(new Error('not asked'));

function fakeEnv(controller: unknown) {
	const update = vi.fn(async () => {});
	const asked = vi.fn();
	const sw = Object.assign(new EventTarget(), {
		controller,
		getRegistration: async () => ({ update }),
		ready: Promise.resolve({ active: { postMessage: asked } })
	});
	const win = new EventTarget();
	let tick = () => {};
	let stopped = false;
	const every = vi.fn((fn: () => void) => {
		tick = fn;
		return () => (stopped = true);
	});
	const env: UpdateEnv = { serviceWorker: sw, window: win, every };
	return { env, sw, win, update, asked, every, tick: () => tick(), stopped: () => stopped };
}

describe('watchUpdates', () => {
	it('offers a reload when a new service worker takes over, not when the first one does', () => {
		const u = new Updates();
		const f = fakeEnv(null);
		const stop = watchUpdates(never, f.env, u);
		f.sw.dispatchEvent(new Event('controllerchange'));
		expect(u.reason).toBeNull();
		f.sw.dispatchEvent(new Event('controllerchange'));
		expect(u.reason).toBe('deployed');
		stop();
		expect(f.stopped()).toBe(true);
	});

	it('has the first service worker take a page it missed, and no other', async () => {
		const missed = fakeEnv(null);
		const has = fakeEnv({});
		const stops = [missed, has].map((f) => watchUpdates(never, f.env, new Updates()));
		await vi.waitFor(() => expect(missed.asked).toHaveBeenCalledWith(CLAIM));
		expect(has.asked).not.toHaveBeenCalled();
		for (const stop of stops) stop();
	});

	it('comes back once closed only for who asks for what the new version has', () => {
		const u = new Updates();
		u.offer('deployed');
		toasts.dismiss(toasts.items[0].id);
		u.offer('deployed');
		expect(toasts.items).toHaveLength(0);
		u.offer('deployed', true);
		u.offer('deployed', true);
		expect(toasts.items).toHaveLength(1);
	});

	it('asks the server itself where there is no service worker', async () => {
		const u = new Updates();
		const f = fakeEnv(null);
		let isNew = false;
		const ask = vi.fn(async () => isNew);
		const stop = watchUpdates(ask, { ...f.env, serviceWorker: undefined }, u);
		f.tick();
		await Promise.resolve();
		expect(u.reason).toBeNull();
		isNew = true;
		f.win.dispatchEvent(new Event('online'));
		await vi.waitFor(() => expect(u.reason).toBe('deployed'));
		expect(ask).toHaveBeenCalledTimes(2);
		expect(toasts.items).toHaveLength(1);
		stop();
	});

	it('looks for a new build every half hour and on reconnecting', async () => {
		const u = new Updates();
		const f = fakeEnv({});
		const stop = watchUpdates(never, f.env, u);
		expect(f.every).toHaveBeenCalledWith(expect.any(Function), CHECK_MS);
		f.tick();
		f.win.dispatchEvent(new Event('online'));
		await vi.waitFor(() => expect(f.update).toHaveBeenCalledTimes(2));
		stop();
		f.win.dispatchEvent(new Event('online'));
		f.sw.dispatchEvent(new Event('controllerchange'));
		await Promise.resolve();
		expect(f.update).toHaveBeenCalledTimes(2);
		expect(u.reason).toBeNull();
	});
});
