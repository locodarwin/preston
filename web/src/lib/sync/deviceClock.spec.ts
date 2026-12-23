// The clock that the windows of one browser share.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuid } from '../uuid';
import { DeviceClock, isFrom } from './deviceClock';
import { HLC_PATTERN } from './hlc';
import type { Op } from './replica.svelte';

const disk = new Map<string, string>();
beforeEach(() => {
	disk.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => disk.get(k) ?? null,
		setItem: (k: string, v: string) => void disk.set(k, v)
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it('has every edit of any window after all that were made before it', () => {
	vi.useFakeTimers();
	const [one, two] = [new DeviceClock(), new DeviceClock()];
	const made = [one, two, two, one, two, one, one, two].map((c) => c.tick());
	expect(made.every((hlc) => HLC_PATTERN.test(hlc))).toBe(true);
	expect([...made].sort()).toEqual(made);
	expect(new Set(made).size).toBe(made.length);
	expect(two.device).toBe(one.device);
	expect(two.node).not.toBe(one.node);
});

it('puts an edit after what it replaces', () => {
	const ahead = `${Date.now() + 40_000}-0003-elsewhere`;
	expect(new DeviceClock().tick(undefined, ahead) > ahead).toBe(true);
});

it('knows the edits of this device from others', () => {
	const clock = new DeviceClock();
	expect(isFrom(clock.tick(), clock.device)).toBe(true);
	expect(isFrom(`1793237300000-0000-${clock.device}`, clock.device)).toBe(true);
	expect(isFrom(`1793237300000-0000-${clock.device}1_ab`, clock.device)).toBe(false);
	expect(isFrom(undefined, clock.device)).toBe(false);
});

describe('a clock that is wrong', () => {
	const MINUTE = 60_000;
	const real = 1_793_237_300_000;
	/** What the device's clock says is this much off. */
	let off = 0;
	/** How long ago it all began, by a right clock. */
	let passed = 0;
	beforeEach(() => {
		[off, passed] = [0, 0];
		vi.spyOn(Date, 'now').mockImplementation(() => real + passed + off);
	});
	afterEach(() => void vi.restoreAllMocks());
	const ms = (hlc: string) => Number(hlc.slice(0, 13)) - real;
	const write = (c: DeviceClock, after = '', fields = {}): Op => {
		passed += 1000;
		const hlc = c.tick(undefined, after);
		return { opId: uuid(), entity: 'note', id: 'n', hlc, fields, made: c.mark(after) };
	};
	const hears = (c: DeviceClock) => c.learn(real + passed, Date.now());

	it.each([3, -3, 600, -600])('is set right by %i minutes', (minutes) => {
		off = minutes * MINUTE;
		const clock = new DeviceClock();
		const [one, two] = [write(clock), write(clock)];
		hears(clock);
		const sent = [one, two].map((op) => clock.asSent(op));
		expect(sent.map((op) => ms(op.hlc))).toEqual([1000, 2000]);
		// What is written from now on needs no more setting right, in any window.
		for (const c of [clock, new DeviceClock()]) {
			const op = write(c);
			expect(ms(op.hlc)).toBe(passed);
			expect(c.asSent(op).hlc).toBe(op.hlc);
		}
		expect(sent.every((op) => !('made' in op))).toBe(true);
	});

	it('keeps an edit after what it replaced, though that is sent with another clock', () => {
		off = 10 * MINUTE;
		const clock = new DeviceClock();
		const theirs = `${real + 40_000}-0000-elsewhere`;
		const one = write(clock, theirs);
		const two = write(clock, one.hlc);
		hears(clock);
		const sent = [one, two].map((op) => clock.asSent(op).hlc);
		expect([theirs, ...sent].sort()).toEqual([theirs, ...sent]);
	});

	it('sends an edit with the same clock when it is sent again', () => {
		off = 10 * MINUTE;
		const clock = new DeviceClock();
		const op = write(clock);
		// The server has not said what time it is, but the edit was made before the clock was
		// set back by hand.
		off = 0;
		passed += 1000;
		const first = clock.asSent(op).hlc;
		passed += 5000;
		expect(clock.asSent(op).hlc).toBe(first);
	});

	it.each([5, -5, 700, -700])('may jump by %i minutes while someone writes', (minutes) => {
		const clock = new DeviceClock();
		const before = [write(clock), write(clock)];
		off = minutes * MINUTE;
		const later = [write(clock), write(new DeviceClock()), write(clock)];
		hears(clock);
		later.push(write(clock));
		const sent = [...before, ...later].map((op) => clock.asSent(op).hlc);
		expect([...sent].sort()).toEqual(sent);
		expect(new Set(sent).size).toBe(sent.length);
		expect(Math.max(...sent.map(ms))).toBeLessThanOrEqual(passed + 31_000);
	});

	it('leaves alone what is a little off, and an answer that was slow', () => {
		const clock = new DeviceClock();
		off = 1500;
		hears(clock);
		expect(ms(write(clock).hlc)).toBe(passed + off);
		clock.learn(real + 9e6, Date.now() - 60_000);
		clock.learn(NaN, Date.now());
		expect(ms(write(clock).hlc)).toBe(passed + off);
	});

	it('gives clocks of whole milliseconds, however long the answer took', () => {
		off = -60 * MINUTE;
		const clock = new DeviceClock();
		clock.learn(real, Date.now() - 7);
		expect(clock.tick()).toMatch(HLC_PATTERN);
	});

	it('sets right the times in an edit that say when it was made', () => {
		off = -600 * MINUTE;
		const clock = new DeviceClock();
		const old = '2020-01-01T00:00:00.000Z';
		const op = write(clock, '', { title: 'Hose', archived_at: old });
		op.fields.deleted_at = new Date(clock.now()).toISOString();
		hears(clock);
		const { fields } = clock.asSent(op);
		expect(fields).toEqual({
			title: 'Hose',
			archived_at: old,
			deleted_at: new Date(real + 1000).toISOString()
		});
	});
});
