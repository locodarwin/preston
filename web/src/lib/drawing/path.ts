// Paths: lines and curves through points that can be moved. A path is one or more parts, each
// open or closed. A point has a handle before it and one after it where the line curves.
//
// Stored, a part begins with [0], open, or [1], closed. Its points follow, each [x, y], or
// [x, y, x1, y1, x2, y2] with its handles.
import type { Box, Point, Shape } from './model';

export interface PathNode {
	at: Point;
	/** Where the line comes in from, and goes out to. None where it is straight. */
	before?: Point;
	after?: Point;
}
export interface PathPart {
	closed: boolean;
	nodes: PathNode[];
}

const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
const round = (n: number) => Math.round(n * 100) / 100 + 0;

export function unpack(points: number[][] | null): PathPart[] {
	const parts: PathPart[] = [];
	for (const p of points ?? []) {
		if (p.length === 1) {
			parts.push({ closed: p[0] === 1, nodes: [] });
			continue;
		}
		if (!parts.length) parts.push({ closed: false, nodes: [] });
		const node: PathNode = { at: [p[0], p[1]] };
		if (p.length === 6) {
			if (p[2] !== p[0] || p[3] !== p[1]) node.before = [p[2], p[3]];
			if (p[4] !== p[0] || p[5] !== p[1]) node.after = [p[4], p[5]];
		}
		parts.at(-1)!.nodes.push(node);
	}
	return parts.filter((p) => p.nodes.length);
}

export function pack(parts: PathPart[]): number[][] {
	const out: number[][] = [];
	for (const part of parts) {
		if (!part.nodes.length) continue;
		out.push([part.closed ? 1 : 0]);
		for (const { at, before, after } of part.nodes)
			out.push(
				(before || after ? [...at, ...(before ?? at), ...(after ?? at)] : [...at]).map(round)
			);
	}
	return out;
}

export const mapParts = (parts: PathPart[], to: (p: Point) => Point): PathPart[] =>
	parts.map((part) => ({
		closed: part.closed,
		nodes: part.nodes.map((n) => ({
			at: to(n.at),
			...(n.before && { before: to(n.before) }),
			...(n.after && { after: to(n.after) })
		}))
	}));

/** A cubic curve, or a straight line, from one node to the next. */
interface Piece {
	from: Point;
	c1: Point;
	c2: Point;
	to: Point;
	straight: boolean;
}
function pieceAt(part: PathPart, i: number): Piece {
	const [a, b] = [part.nodes[i], part.nodes[(i + 1) % part.nodes.length]];
	return {
		from: a.at,
		c1: a.after ?? a.at,
		c2: b.before ?? b.at,
		to: b.at,
		straight: !a.after && !b.before
	};
}
export const piecesOf = (part: PathPart): Piece[] =>
	Array.from({ length: part.nodes.length - (part.closed ? 0 : 1) }, (_, i) => pieceAt(part, i));

/** The `d` of a path. */
export function dOf(parts: PathPart[], fmt: (n: number) => string): string {
	const at = (p: Point) => `${fmt(p[0])} ${fmt(p[1])}`;
	let d = '';
	for (const part of parts) {
		d += `M${at(part.nodes[0].at)}`;
		const pieces = piecesOf(part);
		pieces.forEach((p, i) => {
			if (!p.straight) d += `C${at(p.c1)} ${at(p.c2)} ${at(p.to)}`;
			else if (!(part.closed && i === pieces.length - 1)) d += `L${at(p.to)}`;
		});
		if (part.closed) d += 'Z';
	}
	return d;
}

const lerp = (a: Point, b: Point, t: number): Point => [
	a[0] + (b[0] - a[0]) * t,
	a[1] + (b[1] - a[1]) * t
];
export function pointOn(p: Piece, t: number): Point {
	if (p.straight) return lerp(p.from, p.to, t);
	const u = 1 - t;
	const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
	return [0, 1].map(
		(i) => k[0] * p.from[i] + k[1] * p.c1[i] + k[2] * p.c2[i] + k[3] * p.to[i]
	) as Point;
}

/** The box around a path, as it is drawn rather than around its handles. */
export function boundsOfParts(parts: PathPart[]): Box {
	let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
	const see = ([x, y]: Point) => {
		x0 = Math.min(x0, x);
		y0 = Math.min(y0, y);
		x1 = Math.max(x1, x);
		y1 = Math.max(y1, y);
	};
	for (const part of parts) {
		for (const n of part.nodes) see(n.at);
		for (const p of piecesOf(part)) {
			if (p.straight) continue;
			for (const i of [0, 1]) {
				// Where the curve turns back, along one axis.
				const a = -p.from[i] + 3 * p.c1[i] - 3 * p.c2[i] + p.to[i];
				const b = 2 * (p.from[i] - 2 * p.c1[i] + p.c2[i]);
				const c = p.c1[i] - p.from[i];
				const turns: number[] = [];
				if (Math.abs(a) < 1e-9) {
					if (Math.abs(b) > 1e-9) turns.push(-c / b);
				} else {
					const disc = b * b - 4 * a * c;
					if (disc >= 0)
						turns.push((-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a));
				}
				for (const t of turns) if (t > 0 && t < 1) see(pointOn(p, t));
			}
		}
	}
	return x0 > x1 ? { x: 0, y: 0, w: 0, h: 0 } : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** What a path's points are stretched by to fill its box. */
export function stretch(s: Shape): Point {
	const [w, h] = s.style.frame ?? [0, 0];
	// One of next to nothing is none: what is stretched from it would be past all numbers.
	return [w >= 0.01 ? s.box.w / w : 1, h >= 0.01 ? s.box.h / h : 1];
}

/** A path's parts where they are in the drawing, before it is turned. */
export function partsOf(s: Shape): PathPart[] {
	const [kx, ky] = stretch(s);
	const parts: PathPart[] =
		s.kind === 'pen'
			? s.points?.length
				? [{ closed: false, nodes: s.points.map((p) => ({ at: p as Point })) }]
				: []
			: unpack(s.points);
	return mapParts(parts, ([x, y]) => [s.box.x + x * kx, s.box.y + y * ky]);
}

/** About how long lines are, along the handles of their curves. */
export function lengthOf(parts: PathPart[]): number {
	let sum = 0;
	for (const { nodes, closed } of parts) {
		let at = nodes[0]?.at;
		const go = (to?: Point) => {
			if (!to) return;
			sum += Math.hypot(to[0] - at[0], to[1] - at[1]);
			at = to;
		};
		nodes.forEach((n, i) => {
			if (i) {
				go(nodes[i - 1].after);
				go(n.before);
			}
			go(n.at);
		});
		if (closed) go(nodes[0]?.at);
	}
	return sum;
}

/** A path's box, points and frame, for parts that are where they are in the drawing. */
export function shapedBy(s: Shape, parts: PathPart[]): Shape {
	const box = boundsOfParts(parts);
	return {
		...s,
		kind: s.kind,
		box,
		points: pack(mapParts(parts, ([x, y]) => [x - box.x, y - box.y])),
		style: { ...s.style, frame: [round(box.w), round(box.h)] }
	};
}

// Changing a path's points.

export interface NodeAt {
	part: number;
	node: number;
}

const change = (parts: PathPart[], at: NodeAt, to: (n: PathNode) => PathNode): PathPart[] =>
	parts.map((p, i) =>
		i === at.part ? { ...p, nodes: p.nodes.map((n, j) => (j === at.node ? to(n) : n)) } : p
	);

/** Moves a point, its handles with it. */
export const moveNode = (parts: PathPart[], at: NodeAt, by: Point) =>
	change(
		parts,
		at,
		(n) => mapParts([{ closed: false, nodes: [n] }], (p) => add(p, by))[0].nodes[0]
	);
const add = (p: Point, by: Point): Point => [p[0] + by[0], p[1] + by[1]];

/** Whether the line goes through a point without a corner. */
export function isSmooth({ at, before, after }: PathNode): boolean {
	if (!before || !after) return false;
	const [a, b] = [
		Math.hypot(before[0] - at[0], before[1] - at[1]),
		Math.hypot(after[0] - at[0], after[1] - at[1])
	];
	if (!a || !b) return false;
	const cross = (before[0] - at[0]) * (after[1] - at[1]) - (before[1] - at[1]) * (after[0] - at[0]);
	const dot = (before[0] - at[0]) * (after[0] - at[0]) + (before[1] - at[1]) * (after[1] - at[1]);
	return dot < 0 && Math.abs(cross) / (a * b) < 0.03;
}

/** Moves a handle. The one across turns with it, but for a corner's (`alone`). */
export function moveHandle(
	parts: PathPart[],
	at: NodeAt,
	which: 'before' | 'after',
	to: Point,
	alone = false
): PathPart[] {
	return change(parts, at, (n) => {
		const other = which === 'before' ? 'after' : 'before';
		const next: PathNode = { ...n, [which]: same(to, n.at) ? undefined : to };
		if (!alone && isSmooth(n)) {
			const far = Math.hypot(n[other]![0] - n.at[0], n[other]![1] - n.at[1]);
			const long = Math.hypot(to[0] - n.at[0], to[1] - n.at[1]);
			if (long > 0)
				next[other] = [
					n.at[0] - ((to[0] - n.at[0]) / long) * far,
					n.at[1] - ((to[1] - n.at[1]) / long) * far
				];
		}
		return next;
	});
}

/** The nodes beside one. None at an open end. */
function beside(part: PathPart, i: number): [PathNode | undefined, PathNode | undefined] {
	const n = part.nodes.length;
	return [
		part.nodes[i - 1] ?? (part.closed && n > 1 ? part.nodes[n - 1] : undefined),
		part.nodes[i + 1] ?? (part.closed && n > 1 ? part.nodes[0] : undefined)
	];
}

/** Makes a point a corner, or has the line curve through it. */
export function setSmooth(parts: PathPart[], at: NodeAt, smooth: boolean): PathPart[] {
	const [prev, next] = beside(parts[at.part], at.node);
	return change(parts, at, (n) => (smooth ? smoothed(n, prev, next) : { at: n.at }));
}
function smoothed(n: PathNode, prev?: PathNode, next?: PathNode): PathNode {
	const [a, b] = [prev?.at ?? n.at, next?.at ?? n.at];
	const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
	if (!long) return { at: n.at };
	const u: Point = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
	const reach = (p?: PathNode) => (p ? Math.hypot(p.at[0] - n.at[0], p.at[1] - n.at[1]) / 3 : 0);
	const [r0, r1] = [reach(prev), reach(next)];
	return {
		at: n.at,
		...(r0 && { before: [n.at[0] - u[0] * r0, n.at[1] - u[1] * r0] as Point }),
		...(r1 && { after: [n.at[0] + u[0] * r1, n.at[1] + u[1] * r1] as Point })
	};
}

/** A curve through points, as the curve tool draws. */
export function curveThrough(points: Point[], closed: boolean): PathPart {
	const part: PathPart = { closed, nodes: points.map((at) => ({ at })) };
	return {
		closed,
		nodes: part.nodes.map((n, i) => {
			const [prev, next] = beside(part, i);
			// An open end has a handle too, so that the line leaves it in a curve.
			return prev && next ? smoothed(n, prev, next) : n;
		})
	};
}

/** Puts a point on the line after `at`, a share of the way to the next, which stays as it runs. */
export function addNode(parts: PathPart[], at: NodeAt, t = 0.5): PathPart[] {
	const part = parts[at.part];
	const p = piecesOf(part)[at.node];
	if (!p) return parts;
	const nodes = [...part.nodes];
	if (p.straight) nodes.splice(at.node + 1, 0, { at: pointOn(p, t) });
	else {
		const [a, b, c] = [lerp(p.from, p.c1, t), lerp(p.c1, p.c2, t), lerp(p.c2, p.to, t)];
		const [d, e] = [lerp(a, b, t), lerp(b, c, t)];
		const next = (at.node + 1) % nodes.length;
		nodes[at.node] = { ...nodes[at.node], after: a };
		nodes[next] = { ...nodes[next], before: c };
		nodes.splice(at.node + 1, 0, { at: lerp(d, e, t), before: d, after: e });
	}
	return parts.map((x, i) => (i === at.part ? { ...x, nodes } : x));
}

/** Takes a point out. A part that has no line left goes with it. */
export function removeNode(parts: PathPart[], at: NodeAt): PathPart[] {
	return parts
		.map((p, i) => (i === at.part ? { ...p, nodes: p.nodes.filter((_, j) => j !== at.node) } : p))
		.filter((p) => p.nodes.length > 1);
}

export const setClosed = (parts: PathPart[], part: number, closed: boolean): PathPart[] =>
	parts.map((p, i) => (i === part ? { ...p, closed } : p));

/** The place on a path nearest a point: after which node, and how far along. */
export function nearest(
	parts: PathPart[],
	p: Point
): (NodeAt & { t: number; away: number }) | null {
	let best: (NodeAt & { t: number; away: number }) | null = null;
	parts.forEach((part, i) =>
		piecesOf(part).forEach((piece, j) => {
			for (let k = 0; k <= 32; k++) {
				const q = pointOn(piece, k / 32);
				const away = Math.hypot(q[0] - p[0], q[1] - p[1]);
				if (!best || away < best.away) best = { part: i, node: j, t: k / 32, away };
			}
		})
	);
	return best;
}

/** Fewer points for a line drawn by hand, none of which was further off than `within`. */
export function thin(points: Point[], within: number): Point[] {
	if (points.length < 3) return points;
	const keep = new Set([0, points.length - 1]);
	const todo: [number, number][] = [[0, points.length - 1]];
	while (todo.length) {
		const [i, j] = todo.pop()!;
		const [a, b] = [points[i], points[j]];
		const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
		let [far, at] = [0, -1];
		for (let k = i + 1; k < j; k++) {
			const q = points[k];
			const away = long
				? Math.abs((b[0] - a[0]) * (a[1] - q[1]) - (a[0] - q[0]) * (b[1] - a[1])) / long
				: Math.hypot(q[0] - a[0], q[1] - a[1]);
			if (away > far) [far, at] = [away, k];
		}
		if (far > within) {
			keep.add(at);
			todo.push([i, at], [at, j]);
		}
	}
	return points.filter((_, i) => keep.has(i));
}

/** What a point is called. */
export const nodeName = (parts: PathPart[], at: NodeAt): string => {
	const part = parts[at.part];
	const of = `Point ${at.node + 1} of ${part.nodes.length}`;
	return `${of}${parts.length > 1 ? `, part ${at.part + 1}` : ''}, ${isSmooth(part.nodes[at.node]) ? 'smooth' : 'corner'}`;
};

/** How many points a path has, as they are stored. */
export const countOf = (parts: PathPart[]) => parts.reduce((n, p) => n + p.nodes.length + 1, 0);
