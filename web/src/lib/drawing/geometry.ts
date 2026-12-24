// Where things are: boxes, turned ones too, the sides lines join, the way a line runs, and
// what lines up with what.
import { GRID, holds, isJoin, SIDES, type Box, type Point, type Shape, type Side } from './model';
import { boundsOfParts, partsOf } from './path';

export const center = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2];

/** A point turned about another by degrees, clockwise. */
export function turned(p: Point, about: Point, degrees: number): Point {
	if (!degrees) return p;
	const a = (degrees * Math.PI) / 180;
	const [cos, sin] = [Math.cos(a), Math.sin(a)];
	const [x, y] = [p[0] - about[0], p[1] - about[1]];
	return [about[0] + x * cos - y * sin, about[1] + x * sin + y * cos];
}

/** An angle from -180 up to 180. */
export function plainAngle(degrees: number): number {
	const a = ((((degrees + 180) % 360) + 360) % 360) - 180;
	return Math.round((a === -180 ? 180 : a) * 10) / 10 + 0;
}

/** The middle of a side of a box, where lines join it. */
export function anchor(b: Box, side: Side): Point {
	switch (side) {
		case 'top':
			return [b.x + b.w / 2, b.y];
		case 'bottom':
			return [b.x + b.w / 2, b.y + b.h];
		case 'left':
			return [b.x, b.y + b.h / 2];
		case 'right':
			return [b.x + b.w, b.y + b.h / 2];
	}
}

/** The middle of a side of a shape, as it is turned. */
export const joint = (s: Shape, side: Side): Point =>
	turned(anchor(s.box, side), center(s.box), s.style.turn ?? 0);

const OUT: Record<Side, Point> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

/** The side a line leaves a turned shape's side toward. */
function outward(s: Shape, side: Side): Side {
	const quarter = Math.round((s.style.turn ?? 0) / 90);
	return SIDES[(((SIDES.indexOf(side) + quarter) % 4) + 4) % 4];
}

/** The side of a box that faces a point. */
export function facing(b: Box, p: Point): Side {
	const [cx, cy] = center(b);
	const dx = (p[0] - cx) / Math.max(b.w, 1);
	const dy = (p[1] - cy) / Math.max(b.h, 1);
	if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
	return dy >= 0 ? 'bottom' : 'top';
}

/** The side of a shape nearest a point, for a line dropped on it. */
export function nearestSide(s: Shape, p: Point): Side {
	let best: Side = 'top';
	let d = Infinity;
	for (const side of SIDES) {
		const [x, y] = joint(s, side);
		const e = Math.hypot(x - p[0], y - p[1]);
		if (e < d) {
			d = e;
			best = side;
		}
	}
	return best;
}

export interface Ends {
	a: Point;
	b: Point;
	aSide: Side | null;
	bSide: Side | null;
	/** The way the line leaves each end, where it is on a shape. */
	aDir: Point | null;
	bDir: Point | null;
}

/** Where a line or arrow starts and ends: on its shapes, or at its own points. */
export function endsOf(line: Shape, byId: Map<string, Shape>): Ends {
	const pts = line.points ?? [];
	const back = (s: Shape, p: Point) => turned(p, center(s.box), -(s.style.turn ?? 0));
	const free = (i: number): Point =>
		pts[i] ? [line.box.x + pts[i][0], line.box.y + pts[i][1]] : [line.box.x, line.box.y];
	const from = line.fromId ? byId.get(line.fromId) : undefined;
	const to = line.toId ? byId.get(line.toId) : undefined;
	let a = free(0);
	let b = free(pts.length - 1);
	const aTarget = to ? center(to.box) : b;
	const bTarget = from ? center(from.box) : a;
	let aSide: Side | null = null;
	let bSide: Side | null = null;
	let aDir: Point | null = null;
	let bDir: Point | null = null;
	const dir = (s: Shape, side: Side) => turned(OUT[side], [0, 0], s.style.turn ?? 0);
	if (from) {
		aSide = line.style.fromSide ?? facing(from.box, back(from, aTarget));
		a = joint(from, aSide);
		aDir = dir(from, aSide);
		aSide = outward(from, aSide);
	}
	if (to) {
		bSide = line.style.toSide ?? facing(to.box, back(to, from ? a : bTarget));
		b = joint(to, bSide);
		bDir = dir(to, bSide);
		bSide = outward(to, bSide);
	}
	return { a, b, aSide, bSide, aDir, bDir };
}

/** A number as a drawing is written: a tenth of a pixel at the finest. */
export const fmt = (n: number) => String(Math.round(n * 10) / 10);

/** The path a line runs, and the direction it leaves each end in. */
export function routeOf(
	line: Shape,
	ends: Ends
): { d: string; startDir: Point; endDir: Point; mid: Point } {
	const { a, b } = ends;
	const route = line.style.route ?? (line.kind === 'arrow' ? 'elbow' : 'straight');
	const toward = (p: Point, q: Point): Point => {
		const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
		return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
	};
	if (route === 'curved') {
		const k = Math.max(40, Math.hypot(b[0] - a[0], b[1] - a[1]) / 3);
		const da = ends.aDir ?? toward(a, b);
		const db = ends.bDir ?? toward(b, a);
		const c1: Point = [a[0] + da[0] * k, a[1] + da[1] * k];
		const c2: Point = [b[0] + db[0] * k, b[1] + db[1] * k];
		const mid: Point = [
			(a[0] + 3 * c1[0] + 3 * c2[0] + b[0]) / 8,
			(a[1] + 3 * c1[1] + 3 * c2[1] + b[1]) / 8
		];
		return {
			d: `M${fmt(a[0])} ${fmt(a[1])}C${fmt(c1[0])} ${fmt(c1[1])} ${fmt(c2[0])} ${fmt(c2[1])} ${fmt(b[0])} ${fmt(b[1])}`,
			startDir: toward(c1, a),
			endDir: toward(c2, b),
			mid
		};
	}
	if (route === 'elbow') {
		const horizontal = (s: Side | null, d: Point) =>
			s ? s === 'left' || s === 'right' : Math.abs(d[0]) >= Math.abs(d[1]);
		const delta: Point = [b[0] - a[0], b[1] - a[1]];
		const hA = horizontal(ends.aSide, delta);
		const hB = horizontal(ends.bSide, delta);
		let pts: Point[];
		if (hA && hB) {
			const mx = (a[0] + b[0]) / 2;
			pts = [a, [mx, a[1]], [mx, b[1]], b];
		} else if (!hA && !hB) {
			const my = (a[1] + b[1]) / 2;
			pts = [a, [a[0], my], [b[0], my], b];
		} else if (hA) {
			pts = [a, [b[0], a[1]], b];
		} else {
			pts = [a, [a[0], b[1]], b];
		}
		const d = pts.map((p, i) => `${i ? 'L' : 'M'}${fmt(p[0])} ${fmt(p[1])}`).join('');
		const m = Math.floor((pts.length - 1) / 2);
		return {
			d,
			startDir: toward(pts[1], pts[0]),
			endDir: toward(pts[pts.length - 2], pts[pts.length - 1]),
			mid: [(pts[m][0] + pts[m + 1][0]) / 2, (pts[m][1] + pts[m + 1][1]) / 2]
		};
	}
	return {
		d: `M${fmt(a[0])} ${fmt(a[1])}L${fmt(b[0])} ${fmt(b[1])}`,
		startDir: toward(b, a),
		endDir: toward(a, b),
		mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
	};
}

/** The box around a box that is turned about its middle. */
export function around(b: Box, degrees = 0): Box {
	if (!degrees) return b;
	const c = center(b);
	return boxOf(
		[
			[b.x, b.y],
			[b.x + b.w, b.y],
			[b.x + b.w, b.y + b.h],
			[b.x, b.y + b.h]
		].map((p) => turned(p as Point, c, degrees))
	);
}

/** The box around points. */
export function boxOf(points: readonly (readonly number[])[]): Box {
	let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const [x, y] of points) {
		x0 = Math.min(x0, x);
		y0 = Math.min(y0, y);
		x1 = Math.max(x1, x);
		y1 = Math.max(y1, y);
	}
	return points.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
}

/** The box around everything a shape draws, lines included. */
export function extentOf(s: Shape, byId: Map<string, Shape>): Box {
	if (isJoin(s.kind)) {
		const { a, b } = endsOf(s, byId);
		return boxOf([a, b]);
	}
	const b = s.kind === 'pen' && s.points?.length ? boundsOfParts(partsOf(s)) : s.box;
	return around(b, s.style.turn);
}

/** The box around boxes, or null around none. */
export function union(boxes: Box[]): Box | null {
	if (!boxes.length) return null;
	return boxOf(
		boxes.flatMap((b) => [
			[b.x, b.y],
			[b.x + b.w, b.y + b.h]
		])
	);
}

/** The box around shapes, with room around it; around none, a small one. */
export function boundsOf(
	shapes: Shape[],
	pad = 24,
	byId = new Map(shapes.map((s) => [s.id, s]))
): Box {
	const b = union(shapes.filter((s) => !holds(s.kind)).map((s) => extentOf(s, byId)));
	if (!b) return { x: 0, y: 0, w: 320, h: 160 };
	return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

export function contains(b: Box, p: Point): boolean {
	return p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h;
}

export function overlaps(a: Box, b: Box): boolean {
	return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** A box from two corners, either way round. */
export function boxBetween(p: Point, q: Point): Box {
	return {
		x: Math.min(p[0], q[0]),
		y: Math.min(p[1], q[1]),
		w: Math.abs(q[0] - p[0]),
		h: Math.abs(q[1] - p[1])
	};
}

export const snapTo = (v: number, grid = GRID) => Math.round(v / grid) * grid;

/**
 * How far to nudge a box being moved so that an edge or middle lines up
 * with another shape's, within reach; and the lines that show it.
 */
export function alignTo(
	box: Box,
	others: Box[],
	reach: number
): { dx: number; dy: number; guides: { x?: number; y?: number }[] } {
	const xs = [box.x, box.x + box.w / 2, box.x + box.w];
	const ys = [box.y, box.y + box.h / 2, box.y + box.h];
	let dx = 0;
	let dy = 0;
	let bestX = reach + 1;
	let bestY = reach + 1;
	let gx: number | undefined;
	let gy: number | undefined;
	for (const o of others) {
		const oxs = [o.x, o.x + o.w / 2, o.x + o.w];
		const oys = [o.y, o.y + o.h / 2, o.y + o.h];
		for (const a of xs)
			for (const b of oxs)
				if (Math.abs(b - a) < bestX) {
					bestX = Math.abs(b - a);
					dx = b - a;
					gx = b;
				}
		for (const a of ys)
			for (const b of oys)
				if (Math.abs(b - a) < bestY) {
					bestY = Math.abs(b - a);
					dy = b - a;
					gy = b;
				}
	}
	const guides: { x?: number; y?: number }[] = [];
	if (bestX <= reach) guides.push({ x: gx });
	else dx = 0;
	if (bestY <= reach) guides.push({ y: gy });
	else dy = 0;
	return { dx, dy, guides };
}
