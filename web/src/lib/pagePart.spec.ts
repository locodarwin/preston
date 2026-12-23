import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const updated = vi.hoisted(() => ({ check: vi.fn<() => Promise<boolean>>() }));
vi.mock('$app/state', () => ({ updated }));
import { pagePart } from './pagePart';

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

	it('stays, and says it failed, where there is none or no telling', async () => {
		updated.check.mockResolvedValueOnce(false);
		await expect(pagePart(gone)).rejects.toThrow('Failed to fetch');
		updated.check.mockRejectedValueOnce(new Error('offline'));
		await expect(pagePart(gone)).rejects.toThrow('Failed to fetch');
		expect(reload).not.toHaveBeenCalled();
	});
});
