// The clock that the windows of one browser share.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uuid } from '../uuid';
import { DeviceClock, instead, isFrom } from './deviceClock';
import { HLC_PATTERN, startOf } from './hlc';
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
		vi.spyOn(performance, 'now').mockImplementation(() => passed);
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

	it.each([600, -600])('leaves how a row starts older than any edit, %i minutes off', (minutes) => {
		off = minutes * MINUTE;
		const clock = new DeviceClock();
		const { made, ...edit } = write(clock);
		const starts: Op = { ...edit, hlc: startOf(edit.hlc) };
		expect(made).toBeDefined();
		hears(clock);
		expect(clock.asSent(starts)).toEqual(starts);
		expect(HLC_PATTERN.test(starts.hlc)).toBe(true);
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
		expect(Math.max(...sent.map(ms))).toBeLessThanOrEqual(passed + 56_000);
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

	it('is known in a window that can write nothing down', () => {
		const clock = new DeviceClock();
		write(clock);
		const { setItem } = localStorage;
		localStorage.setItem = () => {
			throw new DOMException('No room.', 'QuotaExceededError');
		};
		off = 10 * MINUTE;
		hears(clock);
		const [one, two] = [write(clock), write(clock)];
		expect([ms(one.hlc), ms(two.hlc)]).toEqual([passed - 1000, passed]);
		localStorage.setItem = setItem;
		write(clock);
		expect(ms(write(new DeviceClock()).hlc)).toBe(passed);
	});

	it('gives clocks the server can read, whatever it says the time is', () => {
		const clock = new DeviceClock();
		for (const said of [5, -9e9, 0, 9_999_999_999_999, 8e15]) {
			clock.learn(said, Date.now());
			const op = write(clock);
			expect(op.hlc).toMatch(HLC_PATTERN);
			expect(clock.asSent(op).hlc).toMatch(HLC_PATTERN);
			hears(clock);
			expect(clock.asSent(op).hlc).toMatch(HLC_PATTERN);
		}
	});

	it('gives all that was deleted together the same time still', () => {
		off = -600 * MINUTE;
		const clock = new DeviceClock();
		const at = new Date(clock.now()).toISOString();
		const ops = Array.from({ length: 40 }, () => write(clock, '', { deleted_at: at }));
		hears(clock);
		const sent = ops.map((op) => clock.asSent(op).fields.deleted_at);
		expect(new Set(sent)).toEqual(new Set([new Date(real).toISOString()]));
	});

	it('goes by the time now after what is dated further ahead than the server takes', () => {
		const clock = new DeviceClock();
		hears(clock);
		const theirs = `${real + 90 * MINUTE}-0000-elsewhere`;
		const [one, two] = [write(clock, theirs), write(clock, theirs)];
		expect(one.hlc > theirs).toBe(true);
		const sent = [one, two].map((op) => clock.asSent(op).hlc);
		expect([...sent].sort()).toEqual(sent);
		for (const hlc of sent) expect(Math.abs(ms(hlc) - passed)).toBeLessThan(5000);
	});

	describe('that was right when the server was last heard', () => {
		const HOUR = 60 * MINUTE;
		const DAY = 24 * HOUR;
		/** Writes with a right clock, has it go wrong, writes again, and hears the server. */
		function goesWrong(how: (clock: DeviceClock) => DeviceClock) {
			let clock = new DeviceClock();
			hears(clock);
			const before = write(clock);
			passed += 20 * MINUTE;
			clock = how(clock);
			const later = write(clock);
			hears(clock);
			return [before, later].map((op) => ms(clock.asSent(op).hlc));
		}

		it.each<[string, (clock: DeviceClock) => DeviceClock]>([
			['is set ahead', (c) => ((off = 8 * HOUR), c)],
			['is set ahead, and back', (c) => ((off = 8 * HOUR), write(c), (off = 0), c)],
			['is set back', (c) => ((off = -8 * HOUR), c)],
			['stood still while the device was off', () => ((off = -8 * HOUR), new DeviceClock())],
			['began in 2020 when it was started', () => ((off = -2500 * DAY), new DeviceClock())]
		])('leaves what was written until then where it was: it %s', (_, how) => {
			const [before, later] = goesWrong(how);
			expect(before).toBe(1000);
			expect(later).toBeLessThanOrEqual(passed);
			expect(later).toBeGreaterThan(passed - 5000);
		});

		it('is as right as ever after the device slept', () => {
			vi.mocked(performance.now).mockImplementation(() => 0);
			expect(goesWrong((c) => c)).toEqual([1000, passed]);
		});
	});

	it('moves all that was written since it was opened, when the server was not heard yet', () => {
		off = -45 * MINUTE;
		let clock = new DeviceClock();
		const ops = [write(clock)];
		clock = new DeviceClock();
		ops.push(write(clock));
		hears(clock);
		// A clock that goes wrong later moves none of it once more.
		off += 90 * MINUTE;
		ops.push(write(clock));
		hears(clock);
		expect(ops.map((op) => ms(clock.asSent(op).hlc))).toEqual([1000, 2000, 3000]);
	});

	it.each([6, 50])(
		'that jumps %i seconds ahead and is set right dates nothing ahead after',
		(n) => {
			const clock = new DeviceClock();
			const other = new DeviceClock();
			hears(clock);
			write(other);
			off = n * 1000;
			const ahead = write(clock);
			off = 0;
			hears(clock);
			// The same field, one that takes its place, and anything else, in each window.
			const same = write(clock, ahead.hlc);
			const [here, there] = [write(clock), write(other)];
			const opened = new DeviceClock();
			opened.observe(ahead.hlc);
			const later = write(opened);
			expect([here, there, later].map((op) => ms(op.hlc))).toEqual([4000, 5000, 6000]);
			expect(same.hlc > ahead.hlc).toBe(true);
			const sent = [ahead, same].map((op) => ms(clock.asSent(op).hlc));
			expect(sent).toEqual([2000, 3000]);
			expect(new Set([ahead, same, here, there, later].map((op) => op.hlc)).size).toBe(5);
		}
	);

	it('that was ahead dates what is written next after all before it, in the same moment too', () => {
		for (let i = 0; i < 20; i++) {
			const [clock, other] = [new DeviceClock(), new DeviceClock()];
			hears(clock);
			off = 50_000;
			const before = clock.tick();
			const made = clock.mark();
			off = 0;
			hears(clock);
			const [one, two] = [clock.tick(), other.tick()];
			expect(one > clock.meant(before, made)).toBe(true);
			expect(two > one).toBe(true);
		}
	});

	describe('that was ahead, and typing that takes the place of what was typed then', () => {
		const LATER = `${real + 40_000}-0000-elsewhere`;
		/** The first save with a clock ahead, and the one that takes its place with a right one. */
		function typing(after: string, sendsFirst: (clock: DeviceClock, op: Op) => string | void) {
			const clock = new DeviceClock();
			hears(clock);
			off = 50_000;
			const first = write(clock, after);
			off = 0;
			hears(clock);
			const next = write(clock, first.hlc);
			next.made = instead(next.made, first.made);
			const sent = sendsFirst(clock, first);
			return [clock.asSent(next).hlc, sent ?? ''];
		}

		it('is dated when it was made', () => {
			expect(ms(typing('', () => {})[0])).toBe(2000);
		});

		it('still comes after what the first took the place of', () => {
			const [next] = typing(LATER, () => {});
			expect(next > LATER).toBe(true);
			expect(ms(next)).toBeLessThan(41_000);
		});

		it.each([
			['this window', false],
			['another', true]
		])('comes after the first, when %s was sending that already', (_, another) => {
			const [next, first] = typing(LATER, (clock, op) => {
				const as = (another ? new DeviceClock() : clock).asSent(op).hlc;
				if (another) clock.wasSent(op.hlc, as);
				return as;
			});
			expect(first > LATER).toBe(true);
			expect(next > first).toBe(true);
			expect(ms(next)).toBeLessThan(41_000);
		});
	});

	it('sends what follows someone 50 seconds ahead as it is', () => {
		const clock = new DeviceClock();
		hears(clock);
		clock.observe(`${real + 50_000}-0000-elsewhere`);
		const op = write(clock);
		expect(clock.asSent(op).hlc).toBe(op.hlc);
		expect(ms(op.hlc)).toBe(50_000);
	});
});
