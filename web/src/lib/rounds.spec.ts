import { describe, expect, it } from 'vitest';
import { Rounds } from './rounds';

/** Work that ends when it is told to. */
function held() {
	const ends: ((goesOn: boolean) => void)[] = [];
	return { ends, work: () => new Promise<boolean>((done) => ends.push(done)) };
}
const later = () => new Promise((done) => setTimeout(done));

describe('rounds', () => {
	it('does one at a time, and once more however often it was asked', async () => {
		const [{ ends, work }, rounds] = [held(), new Rounds()];
		const all = [rounds.run(work), rounds.run(work), rounds.run(work)];
		expect(ends.length).toBe(1);
		ends[0](true);
		await later();
		expect(ends.length).toBe(2);
		ends[1](true);
		await Promise.all(all);
		expect(ends.length).toBe(2);
	});

	it('ends with a round that says so, and starts afresh after', async () => {
		const [{ ends, work }, rounds] = [held(), new Rounds()];
		const done = rounds.run(work);
		rounds.again();
		ends[0](false);
		await done;
		expect(ends.length).toBe(1);
		const next = rounds.run(work);
		ends[1](true);
		await next;
		expect(ends.length).toBe(2);
	});

	it('is idle again after a failure, and asking for more when idle does nothing', async () => {
		const rounds = new Rounds();
		await expect(rounds.run(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
		rounds.again();
		let n = 0;
		await rounds.run(async () => void n++);
		expect(n).toBe(1);
	});
});
