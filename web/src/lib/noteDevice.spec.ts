import { expect, it } from 'vitest';
import { withTab } from './noteDevice.svelte';

it('gives a note one tab, after the one it was opened from', () => {
	expect(withTab([], 'a')).toEqual(['a']);
	expect(withTab(['a', 'b'], 'a', 'b')).toBeNull();
	expect(withTab(['a', 'b'], 'c', 'a')).toEqual(['a', 'c', 'b']);
	expect(withTab(['a', 'b'], 'c', 'gone')).toEqual(['a', 'b', 'c']);
});

it('has twelve at most, and keeps the one it was opened from', () => {
	const full = Array.from({ length: 12 }, (_, i) => `n${i}`);
	expect(withTab(full, 'new', 'n0')).toEqual(['n0', 'new', ...full.slice(2)]);
	expect(withTab(full, 'new', 'n11')).toEqual([...full.slice(1), 'new']);
});
