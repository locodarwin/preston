import { describe, expect, it } from 'vitest';
import { fitted, notWritten, refusedAgain, TAKEN, WRITTEN, type Stored } from './states';

describe('what came of the edits sent', () => {
	it('counts refusals in a row, and keeps the message about them', () => {
		const once = refusedAgain(TAKEN);
		expect(once).toEqual({ is: 'refused', times: 1 });
		expect(refusedAgain({ ...once, told: 7 })).toEqual({ is: 'refused', times: 2, told: 7 });
	});
});

describe('the shelf of Recovered text', () => {
	it('remembers that it was full, so that it is said once', () => {
		expect(fitted('has room')).toBe('has room');
		expect(fitted('full')).toBe('was full');
		expect(fitted('was full')).toBe('was full');
	});
});

describe('where edits are', () => {
	const page: Stored = { is: 'on the page', tries: 2 };
	it('is on the page once the journal has no room', () => {
		expect(notWritten(WRITTEN, true, false)).toEqual({ is: 'in the journal', tries: 0 });
		expect(notWritten(WRITTEN, false, false)).toEqual({ is: 'on the page', tries: 0 });
		expect(notWritten({ is: 'in the journal', tries: 3 }, false, true).is).toBe('on the page');
	});
	it('leaves the page only once something that was there has been kept', () => {
		expect(notWritten(page, true, false)).toEqual(page);
		expect(notWritten(page, true, true)).toEqual({ is: 'in the journal', tries: 2 });
	});
});
