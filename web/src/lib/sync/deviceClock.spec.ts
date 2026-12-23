// The clock that the windows of one browser share.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DeviceClock, isFrom } from './deviceClock';
import { HLC_PATTERN } from './hlc';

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
