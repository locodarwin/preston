import { describe, expect, it } from 'vitest';
import { clampWidth, SIDEBAR, NOTE_TREE } from './layout.svelte';

describe('clampWidth', () => {
	it('keeps widths between their limits, in whole pixels', () => {
		expect(clampWidth(100, SIDEBAR)).toBe(SIDEBAR.min);
		expect(clampWidth(5000, NOTE_TREE)).toBe(NOTE_TREE.max);
		expect(clampWidth(300.4, SIDEBAR)).toBe(300);
	});
});
