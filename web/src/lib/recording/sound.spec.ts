import { expect, it } from 'vitest';
import { clockOf, pickKind, soundName, withLength } from './sound';

it('records as WebM where it can, else as what Safari makes', () => {
	expect(pickKind((k) => k.startsWith('audio/webm'))).toBe('audio/webm;codecs=opus');
	expect(pickKind((k) => k === 'audio/mp4')).toBe('audio/mp4');
	expect(pickKind(() => false)).toBe('');
});

it('names a file by its time and kind, with nothing a file name can’t hold', () => {
	const at = new Date(2026, 11, 4, 9, 5, 7);
	expect(soundName('audio/webm;codecs=opus', at)).toBe('Voice note 2026-12-04 09.05.07.webm');
	expect(soundName('audio/mp4', at)).toBe('Voice note 2026-12-04 09.05.07.m4a');
});

it('says times as a clock does', () => {
	expect([0, 65.9, 3600, NaN, Infinity].map(clockOf)).toEqual([
		'0:00',
		'1:05',
		'1:00:00',
		'0:00',
		'0:00'
	]);
});

const hex = (s: string) =>
	Uint8Array.from(s.replace(/\s/g, '').match(/../g)!, (x) => parseInt(x, 16));
// What Chromium begins with, cut short: the head, a segment of no known size, its info
// (the scale, a name) and the start of a cluster.
const HEAD = '1a45dfa3 84 42868101 18538067 01ffffffffffffff';
const INFO = '1549a966 8b 2ad7b1 83 0f4240 4d8081 43';
const CLUSTER = '1f43b675 01ffffffffffffff e78100';

it('puts its length in a WebM recording, and leaves all else in it', () => {
	const out = withLength(hex(HEAD + INFO + CLUSTER), 61_500);
	const at = hex(HEAD).length + 4;
	expect([...out.subarray(at, at + 8)]).toEqual([1, 0, 0, 0, 0, 0, 0, 22]);
	expect([...out.subarray(at + 8, at + 19)]).toEqual([...hex(INFO).subarray(5)]);
	const view = new DataView(out.buffer, at + 19);
	expect(view.getUint16(0)).toBe(0x4489);
	expect(view.getFloat64(3)).toBe(61_500);
	expect([...out.subarray(at + 30)]).toEqual([...hex(CLUSTER)]);
	// Once it is there, it is not put in again.
	expect(withLength(out, 5)).toBe(out);
});

it('leaves what is not such a recording as it is', () => {
	for (const s of ['', '00', '1a45dfa3', HEAD, 'fffb9064', HEAD + '1549a966 8b 2ad7'])
		expect(withLength(hex(s || '00'), 5)).toHaveLength(hex(s || '00').length);
});
