import { describe, expect, it } from 'vitest';
import { reachBody, reachOf } from './tokenReach';

const names: Record<string, string> = {
	a: 'House',
	b: 'Garden',
	c: 'Trips'
};
const nameOf = (id: string) => names[id] ?? 'A notebook you left';

describe('reachOf', () => {
	it('says all', () => {
		expect(reachOf(undefined, nameOf)).toEqual({ text: 'All your notebooks', title: '' });
	});
	it('names one', () => {
		expect(reachOf(['a'], nameOf)).toEqual({ text: 'House', title: '' });
	});
	it('counts several, their names on hover in order', () => {
		expect(reachOf(['a', 'b', 'c'], nameOf)).toEqual({
			text: '3 notebooks',
			title: 'Garden, House, Trips'
		});
	});
	it('says none when every one it reached is gone', () => {
		expect(reachOf([], nameOf).text).toBe('No notebook');
	});
	it('names a notebook left', () => {
		expect(reachOf(['x', 'a'], nameOf).title).toBe('A notebook you left, House');
	});
});

describe('reachBody', () => {
	it('sends all as an empty list', () => {
		expect(reachBody(null)).toEqual([]);
		expect(reachBody(['a'])).toEqual(['a']);
	});
});
