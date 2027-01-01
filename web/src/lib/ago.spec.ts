import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ago } from './ago';

const now = new Date(2026, 11, 22, 15, 0);
const at = (...d: [number, number, number, number, number]) => ago(new Date(...d), now);

describe('how long ago', () => {
	// A date of another year has its year, by the clock: this one's.
	beforeAll(() => void vi.useFakeTimers({ now }));
	afterAll(() => void vi.useRealTimers());

	it('is minutes, hours, days by name, then a date', () => {
		expect(ago(now, now)).toBe('Now');
		// Another device's clock can be ahead.
		expect(at(2026, 11, 22, 15, 5)).toBe('Now');
		expect(at(2026, 11, 22, 14, 51)).toBe('9 min');
		expect(at(2026, 11, 22, 12, 40)).toBe('2 h');
		expect(at(2026, 11, 21, 23, 50)).toBe('Yesterday');
		expect(at(2026, 11, 20, 9, 0)).toBe('Sunday');
		expect(at(2026, 11, 16, 9, 0)).toBe('Wednesday');
		expect(at(2026, 11, 15, 9, 0)).toBe('Dec 15');
		expect(at(2025, 10, 3, 9, 0)).toMatch(/2025/);
	});

	it('goes by the calendar just after midnight', () => {
		const late = new Date(2026, 11, 22, 0, 30);
		expect(ago(new Date(2026, 11, 21, 23, 50), late)).toBe('40 min');
		expect(ago(new Date(2026, 11, 21, 22, 50), late)).toBe('Yesterday');
	});
});
