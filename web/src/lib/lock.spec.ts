import { describe, expect, it } from 'vitest';
import { hashOf, isPin, isShut, keptOf, minutesOf, waitFor, type Kept } from './lock';

const kept = (minutes: number | null): Kept => ({ salt: 's', hash: 'h', minutes });
const NOW = 1_800_000_000_000;

describe('the lock', () => {
	it('closes after the minutes given without use, at once when asked, and never by itself if so set', () => {
		expect(isShut(null, 0, NOW)).toBe(false);
		expect(isShut(kept(3), NOW - 179_000, NOW)).toBe(false);
		expect(isShut(kept(3), NOW - 180_000, NOW)).toBe(true);
		expect(isShut(kept(null), NOW - 1e10, NOW)).toBe(false);
		expect(isShut(kept(null), 0, NOW)).toBe(true);
		// A clock set back a day.
		expect(isShut(kept(3), NOW + 86_400_000, NOW)).toBe(true);
	});

	it('takes any whole number of minutes', () => {
		expect(['1', '7', '1440'].map(minutesOf)).toEqual([1, 7, 1440]);
		expect(['', '0', '-3', '2.5', 'x'].map(minutesOf)).toEqual([null, null, null, null, null]);
	});

	it('knows a PIN by its hash', () => {
		expect(isPin('1234') && !isPin('123') && !isPin('12a4')).toBe(true);
		expect(hashOf('1234', 'a')).toBe(hashOf('1234', 'a'));
		expect(hashOf('1234', 'a')).not.toBe(hashOf('1235', 'a'));
		expect(hashOf('1234', 'a')).not.toBe(hashOf('1234', 'b'));
	});

	it('reads nothing that is not a lock', () => {
		expect(keptOf(null)).toBeNull();
		expect(keptOf('{')).toBeNull();
		expect(keptOf('{"minutes":3}')).toBeNull();
		expect(keptOf(JSON.stringify(kept(3)))).toMatchObject(kept(3));
	});

	it('makes wrong PINs wait after the fifth', () => {
		expect(waitFor({ n: 4, at: NOW }, NOW)).toBe(0);
		expect(waitFor({ n: 5, at: NOW }, NOW + 10_000)).toBe(20_000);
		expect(waitFor({ n: 9, at: NOW }, NOW + 30_000)).toBe(0);
	});
});
