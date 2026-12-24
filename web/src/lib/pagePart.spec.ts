import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const updated = vi.hoisted(() => ({ check: vi.fn<() => Promise<boolean>>() }));
vi.mock('$app/state', () => ({ updated }));
import { pagePart } from './pagePart';
import { NEEDS_CONNECTION } from './part';
import { toasts } from './toasts.svelte';

const gone = () => Promise.reject(new Error('Failed to fetch dynamically imported module'));

describe('pagePart', () => {
	const reload = vi.fn();
	beforeEach(() => vi.stubGlobal('location', { reload }));
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.resetAllMocks();
	});

	it('gives the part, and asks nothing of the server', async () => {
		await expect(pagePart(async () => 'editor')).resolves.toBe('editor');
		expect(updated.check).not.toHaveBeenCalled();
	});

	it('starts the page again where the server has a new build', async () => {
		updated.check.mockResolvedValue(true);
		const settled = vi.fn();
		void pagePart(gone).then(settled, settled);
		await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
		// The page is going: nothing is drawn, and nothing fails, meanwhile.
		expect(settled).not.toHaveBeenCalled();
	});

	it('stays where there is none or no telling, says so once, and has the part when it can', async () => {
		vi.useFakeTimers();
		for (const answer of [
			() => Promise.resolve(false),
			() => Promise.reject(new Error('offline'))
		]) {
			updated.check.mockImplementation(answer);
			let isBack = false;
			const settled = vi.fn();
			void pagePart(() => (isBack ? Promise.resolve('editor') : gone())).then(settled, settled);
			await vi.advanceTimersByTimeAsync(4000);
			expect(toasts.items.map((t) => t.message)).toEqual([NEEDS_CONNECTION]);
			expect(settled).not.toHaveBeenCalled();
			isBack = true;
			await vi.advanceTimersByTimeAsync(15_000);
			expect(settled).toHaveBeenCalledExactlyOnceWith('editor');
			for (const t of toasts.items) toasts.dismiss(t.id);
		}
		expect(reload).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it('gives any other error as it is', async () => {
		await expect(pagePart(() => Promise.reject(new Error('a fault')))).rejects.toThrow('a fault');
		expect(updated.check).not.toHaveBeenCalled();
	});
});
