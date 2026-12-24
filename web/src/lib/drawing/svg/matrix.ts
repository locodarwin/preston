// Transforms: how a file moves, turns and stretches what is in it.
import type { Point } from '../model';

/** x' = a x + c y + e, y' = b x + d y + f. */
export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];
export const SAME: Matrix = [1, 0, 0, 1, 0, 0];

/** `inner` first, and then `outer`. */
export const times = (o: Matrix, i: Matrix): Matrix => [
	o[0] * i[0] + o[2] * i[1],
	o[1] * i[0] + o[3] * i[1],
	o[0] * i[2] + o[2] * i[3],
	o[1] * i[2] + o[3] * i[3],
	o[0] * i[4] + o[2] * i[5] + o[4],
	o[1] * i[4] + o[3] * i[5] + o[5]
];
export const through = (m: Matrix, [x, y]: Point): Point => [
	m[0] * x + m[2] * y + m[4],
	m[1] * x + m[3] * y + m[5]
];
export const moveBy = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
export const scaleBy = (x: number, y: number): Matrix => [x, 0, 0, y, 0, 0];
/** How much larger things get, over both ways. */
export const growth = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

const FARTHEST = 1e7;
/** A number as written, held to what can be drawn, or null. */
export function number(v: string | undefined): number | null {
	if (!v) return null;
	const n = Number(v);
	return Number.isFinite(n) ? Math.min(FARTHEST, Math.max(-FARTHEST, n)) : null;
}
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
/** The numbers in a list, `most` of them at the most. */
export function numbers(v: string | undefined, most = 1000): number[] {
	const out: number[] = [];
	for (const [m] of (v ?? '').matchAll(NUMBER)) {
		if (out.length >= most) break;
		const n = Number(m);
		out.push(Number.isFinite(n) ? Math.min(FARTHEST, Math.max(-FARTHEST, n)) : 0);
	}
	return out;
}

const rad = (deg: number) => (deg * Math.PI) / 180;
/** Reads a transform attribute. One that is not understood does nothing. */
export function transformIn(v: string | undefined): Matrix {
	let m = SAME;
	if (!v) return m;
	let steps = 0;
	for (const [, kind, list] of v.slice(0, 20_000).matchAll(/([a-z]{4,9})\s*\(([^()]{0,400})\)/gi)) {
		if (++steps > 100) break;
		const n = numbers(list, 6);
		const [a = 0, b = 0, c = 0] = n;
		let t = SAME;
		switch (kind.toLowerCase()) {
			case 'matrix':
				if (n.length === 6) t = n as Matrix;
				break;
			case 'translate':
				t = moveBy(a, b);
				break;
			case 'translatex':
				t = moveBy(a, 0);
				break;
			case 'translatey':
				t = moveBy(0, a);
				break;
			case 'scale':
				t = scaleBy(a, n.length > 1 ? b : a);
				break;
			case 'rotate': {
				const [s, k] = [Math.sin(rad(a)), Math.cos(rad(a))];
				t = times(times(moveBy(b, c), [k, s, -s, k, 0, 0]), moveBy(-b, -c));
				break;
			}
			case 'skewx':
				t = [1, 0, Math.tan(rad(a)), 1, 0, 0];
				break;
			case 'skewy':
				t = [1, Math.tan(rad(a)), 0, 1, 0, 0];
				break;
		}
		m = times(m, t);
	}
	return m.every((n) => Math.abs(n) <= FARTHEST) ? m : SAME;
}

/**
 * A transform as a turn and a stretch along each side, for what stays a box in it: nothing that
 * is made aslant does.
 */
export function takenApart(
	m: Matrix
): { turn: number; kx: number; ky: number; flip: boolean } | null {
	const [a, b, c, d] = m;
	const [kx, ky] = [Math.hypot(a, b), Math.hypot(c, d)];
	if (kx < 1e-9 || ky < 1e-9) return null;
	if (Math.abs(a * c + b * d) > 1e-4 * kx * ky) return null;
	const turn = (Math.atan2(b, a) * 180) / Math.PI;
	return { turn: Math.round(turn * 1000) / 1000 + 0, kx, ky, flip: a * d - b * c < 0 };
}

/** How a viewBox fills the room it is given. */
export function boxInto(
	[x, y, w, h]: readonly number[],
	width: number,
	height: number,
	fit: string | undefined
): Matrix {
	let [kx, ky] = [width / w, height / h];
	const [align = 'xMidYMid', slice] = (fit ?? '').trim().split(/\s+/);
	let [dx, dy] = [0, 0];
	if (align !== 'none') {
		kx = ky = slice === 'slice' ? Math.max(kx, ky) : Math.min(kx, ky);
		const part = (s: string) => (s === 'Min' ? 0 : s === 'Max' ? 1 : 0.5);
		dx = (width - w * kx) * part(align.slice(1, 4));
		dy = (height - h * ky) * part(align.slice(5, 8));
	}
	return [kx, 0, 0, ky, dx - x * kx, dy - y * ky];
}
