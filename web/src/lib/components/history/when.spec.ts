import { describe, expect, it } from 'vitest';
import { day, moment } from './when';

const NOW = new Date(2026, 11, 18, 9, 0);

describe('when a version is from', () => {
	it('is today and yesterday by the calendar, not by hours', () => {
		expect(moment(new Date(2026, 11, 18, 0, 5), NOW)).toMatch(/^Today, 12:05/);
		expect(moment(new Date(2026, 11, 17, 23, 55), NOW)).toMatch(/^Yesterday, 11:55/);
		expect(day(new Date(2026, 11, 16, 23, 55), NOW)).toBe('December 16');
	});

	it('has its year when that was another one', () => {
		expect(day(new Date(2026, 0, 3), NOW)).toBe('January 3');
		expect(day(new Date(2025, 10, 22), NOW)).toBe('November 22, 2025');
	});
});
