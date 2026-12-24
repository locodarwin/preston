import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appSettings, followQuickNote } from './desktop';

const bridge = new EventTarget() as EventTarget & { __TAURI_INTERNALS__?: { invoke: unknown } };
beforeEach(() => void vi.stubGlobal('window', bridge));
afterEach(() => {
	delete bridge.__TAURI_INTERNALS__;
	vi.unstubAllGlobals();
});
const settle = () => new Promise((r) => setTimeout(r));

describe('a quick note the app is asked for', () => {
	it('opens if it was asked for before the page had loaded, and each time after', async () => {
		let asked = true;
		bridge.__TAURI_INTERNALS__ = {
			invoke: async () => {
				const was = asked;
				asked = false;
				return was;
			}
		};
		const open = vi.fn();
		const stop = followQuickNote(open, () => {});
		await settle();
		expect(open).toHaveBeenCalledTimes(1);
		// Nobody asked: a page can't open one by the event alone.
		window.dispatchEvent(new Event('preston-quick-note'));
		await settle();
		expect(open).toHaveBeenCalledTimes(1);
		asked = true;
		window.dispatchEvent(new Event('preston-quick-note'));
		await settle();
		expect(open).toHaveBeenCalledTimes(2);
		stop();
		asked = true;
		window.dispatchEvent(new Event('preston-quick-note'));
		await settle();
		expect(open).toHaveBeenCalledTimes(2);
	});

	it('is nothing in a browser, or in an app older than it', async () => {
		const open = vi.fn();
		followQuickNote(open, () => {})();
		expect(await appSettings()).toBeNull();
		bridge.__TAURI_INTERNALS__ = { invoke: () => Promise.reject(new Error('not allowed')) };
		followQuickNote(open, () => {})();
		await settle();
		expect(open).not.toHaveBeenCalled();
		expect(await appSettings()).toBeNull();
	});
});
