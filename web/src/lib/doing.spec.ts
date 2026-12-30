import { describe, expect, it } from 'vitest';
import { Doing } from './doing.svelte';

describe('doing one thing', () => {
	it('is at work until it is done, and starts nothing else meanwhile', async () => {
		const doing = new Doing();
		let end = () => {};
		const done = doing.run(() => new Promise<void>((ok) => (end = ok)), 'save');
		expect([doing.busy, doing.on, doing.error]).toEqual([true, 'save', '']);
		let others = 0;
		await doing.run(async () => others++);
		expect(others).toBe(0);
		end();
		await done;
		expect([doing.busy, doing.on]).toEqual([false, '']);
	});

	it('says what went wrong until the next try', async () => {
		const doing = new Doing();
		const err = new Error('no');
		await doing.run(() => Promise.reject(err));
		expect([doing.busy, doing.cause]).toEqual([false, err]);
		expect(doing.error).not.toBe('');
		const next = doing.run(async () => {});
		expect(doing.error).toBe('');
		await next;
	});

	it('keeps what the work itself says went wrong', async () => {
		const doing = new Doing();
		await doing.run(async () => doing.fail('Not this one.'));
		expect(doing.error).toBe('Not this one.');
		doing.clear();
		expect(doing.error).toBe('');
	});
});
