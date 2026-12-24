// The outlines of the shapes that are more than a box, an ellipse or a diamond, and the room
// that each kind has for words.
import { fmt } from './geometry';
import type { Box, Point, Shape, ShapeKind } from './model';

/** Corners, as shares of the box they are in. */
const CORNERS: Partial<Record<ShapeKind, Point[]>> = {
	triangle: [
		[0.5, 0],
		[1, 1],
		[0, 1]
	],
	parallelogram: [
		[0.2, 0],
		[1, 0],
		[0.8, 1],
		[0, 1]
	],
	trapezoid: [
		[0.2, 0],
		[0.8, 0],
		[1, 1],
		[0, 1]
	],
	pentagon: round(5),
	hexagon: [
		[0.25, 0],
		[0.75, 0],
		[1, 0.5],
		[0.75, 1],
		[0.25, 1],
		[0, 0.5]
	],
	octagon: [
		[0.29, 0],
		[0.71, 0],
		[1, 0.29],
		[1, 0.71],
		[0.71, 1],
		[0.29, 1],
		[0, 0.71],
		[0, 0.29]
	],
	star: round(5, 0.42),
	cross: [
		[0.33, 0],
		[0.67, 0],
		[0.67, 0.33],
		[1, 0.33],
		[1, 0.67],
		[0.67, 0.67],
		[0.67, 1],
		[0.33, 1],
		[0.33, 0.67],
		[0, 0.67],
		[0, 0.33],
		[0.33, 0.33]
	],
	'arrow-block': [
		[0, 0.25],
		[0.65, 0.25],
		[0.65, 0],
		[1, 0.5],
		[0.65, 1],
		[0.65, 0.75],
		[0, 0.75]
	]
};

/** The corners of an even shape of `n` points, or of a star, as far as they go in a box. */
function round(n: number, inner?: number): Point[] {
	const all: Point[] = [];
	const count = inner ? n * 2 : n;
	for (let i = 0; i < count; i++) {
		const r = inner && i % 2 ? inner : 1;
		const a = (i / count) * 2 * Math.PI - Math.PI / 2;
		all.push([Math.cos(a) * r, Math.sin(a) * r]);
	}
	const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])];
	const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
	const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
	return all.map(([x, y]) => [(x - x0) / w, (y - y0) / h]);
}

/** A path for a kind drawn as one, or null for those with an element of their own. */
export function outline(kind: ShapeKind, b: Box): string | null {
	const at = ([x, y]: Point) => `${fmt(b.x + x * b.w)} ${fmt(b.y + y * b.h)}`;
	const corners = CORNERS[kind];
	if (corners) return `M${corners.map(at).join('L')}Z`;
	const curve = (...p: Point[]) => `C${p.map(at).join(' ')}`;
	if (kind === 'cloud')
		return (
			`M${at([0.25, 0.95])}` +
			curve([0.08, 0.95], [0, 0.82], [0, 0.68]) +
			curve([0, 0.53], [0.08, 0.42], [0.19, 0.4]) +
			curve([0.19, 0.16], [0.33, 0.02], [0.5, 0.02]) +
			curve([0.65, 0.02], [0.76, 0.12], [0.79, 0.28]) +
			curve([0.92, 0.28], [1, 0.42], [1, 0.6]) +
			curve([1, 0.8], [0.91, 0.95], [0.77, 0.95]) +
			'Z'
		);
	if (kind === 'bubble') {
		// The tail takes the lowest fifth.
		const r = Math.min(10, b.w / 4, b.h / 4);
		const [x1, y1] = [b.x + b.w, b.y + b.h * 0.8];
		const arc = (x: number, y: number) => `A${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x)} ${fmt(y)}`;
		return (
			`M${fmt(b.x + r)} ${fmt(b.y)}H${fmt(x1 - r)}${arc(x1, b.y + r)}V${fmt(y1 - r)}${arc(x1 - r, y1)}` +
			`H${fmt(b.x + b.w * 0.42)}L${fmt(b.x + b.w * 0.2)} ${fmt(b.y + b.h)}L${fmt(b.x + b.w * 0.24)} ${fmt(y1)}` +
			`H${fmt(b.x + r)}${arc(b.x, y1 - r)}V${fmt(b.y + r)}${arc(b.x + r, b.y)}Z`
		);
	}
	return null;
}

export const PAD = 8;
export const cylinderRy = (b: Box) => Math.min(b.h * 0.15, 14);

/** Where the words of the other kinds go: x, y, width and height as shares of the box. */
const ROOMS: Partial<Record<ShapeKind, [number, number, number, number]>> = {
	diamond: [0.2, 0.25, 0.6, 0.5],
	ellipse: [0.15, 0.15, 0.7, 0.7],
	triangle: [0.25, 0.45, 0.5, 0.5],
	parallelogram: [0.2, 0.08, 0.6, 0.84],
	trapezoid: [0.2, 0.08, 0.6, 0.84],
	pentagon: [0.18, 0.3, 0.64, 0.6],
	hexagon: [0.2, 0.08, 0.6, 0.84],
	octagon: [0.12, 0.15, 0.76, 0.7],
	star: [0.28, 0.38, 0.44, 0.36],
	cross: [0.05, 0.35, 0.9, 0.3],
	cloud: [0.14, 0.3, 0.72, 0.55],
	bubble: [0.06, 0.04, 0.88, 0.72],
	'arrow-block': [0.04, 0.27, 0.8, 0.46]
};

/** The room a shape's words have inside it. */
export function textRoom(s: Shape): Box {
	const b = s.box;
	const room = ROOMS[s.kind];
	if (room) {
		const [x, y, w, h] = room;
		return { x: b.x + b.w * x, y: b.y + b.h * y, w: b.w * w, h: b.h * h };
	}
	if (s.kind === 'cylinder') {
		const ry = cylinderRy(b);
		return { x: b.x + PAD, y: b.y + ry * 2, w: b.w - PAD * 2, h: b.h - ry * 3 };
	}
	if (s.kind === 'text') return { x: b.x, y: b.y, w: Math.max(1, b.w), h: b.h };
	return { x: b.x + PAD, y: b.y + PAD, w: Math.max(1, b.w - PAD * 2), h: b.h - PAD * 2 };
}

/** The size a kind is when it is put down with a click. */
export function usualSize(kind: ShapeKind): [number, number] {
	switch (kind) {
		case 'ellipse':
			return [160, 80];
		case 'cylinder':
			return [128, 112];
		case 'sticky':
			return [160, 160];
		case 'text':
			return [160, 40];
		case 'diamond':
		case 'triangle':
		case 'cloud':
		case 'bubble':
			return [160, 112];
		case 'pentagon':
		case 'octagon':
		case 'star':
		case 'cross':
			return [128, 128];
		default:
			return [160, 72];
	}
}
