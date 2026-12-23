import { describe, expect, it, vi } from 'vitest';
import { forgetRegistered, onSignOut } from './forgetting';

describe('signing out', () => {
	it('runs what each module registered, so nothing held in memory is left for the next person', () => {
		const forget = vi.fn();
		onSignOut(forget);
		forgetRegistered();
		expect(forget).toHaveBeenCalledOnce();
	});
});
