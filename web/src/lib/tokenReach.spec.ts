import { describe, expect, it } from 'vitest';
import { reachBody, reachOf } from './tokenReach';

const names: Record<string, string> = {
	a: 'Novels',
	b: 'Garden',
	c: 'Poems'
};
const nameOf = (id: string) => names[id] ?? 'A library you left';

describe('reachOf', () => {
	it('says all', () => {
		expect(reachOf(undefined, nameOf)).toEqual({ text: 'All your libraries', title: '' });
	});
	it('names one', () => {
		expect(reachOf(['a'], nameOf)).toEqual({ text: 'Novels', title: '' });
	});
	it('counts several, their names on hover in order', () => {
		expect(reachOf(['a', 'b', 'c'], nameOf)).toEqual({
			text: '3 libraries',
			title: 'Garden, Novels, Poems'
		});
	});
	it('says none when every one it reached is gone', () => {
		expect(reachOf([], nameOf).text).toBe('No library');
	});
	it('names a library left', () => {
		expect(reachOf(['x', 'a'], nameOf).title).toBe('A library you left, Novels');
	});
});

describe('reachBody', () => {
	it('sends all as an empty list', () => {
		expect(reachBody(null)).toEqual([]);
		expect(reachBody(['a'])).toEqual(['a']);
	});
});
