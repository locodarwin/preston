import { describe, expect, it } from 'vitest';
import { arriving, untilIn } from './arriving.svelte';

describe('pictures on their way to a page', () => {
	it('counts each until it is in, for its own page', async () => {
		let first = () => {};
		let second = () => {};
		const a = untilIn('p1', () => new Promise<void>((done) => (first = done)));
		const b = untilIn('p1', () => new Promise<void>((done) => (second = done)));
		expect(arriving('p1')).toBe(2);
		expect(arriving('p2')).toBe(0);
		first();
		await a;
		expect(arriving('p1')).toBe(1);
		second();
		await b;
		expect(arriving('p1')).toBe(0);
	});

	it('lets go of one that failed', async () => {
		await expect(untilIn('p1', () => Promise.reject(new Error('no')))).rejects.toThrow('no');
		expect(arriving('p1')).toBe(0);
	});
});
