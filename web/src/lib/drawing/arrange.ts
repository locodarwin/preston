// Moving, sizing, turning, flipping and lining up shapes. Each takes shapes and gives them back
// as they become. A group has no place of its own: what is done to it is done to what is in it.
import { around, boxOf, center, endsOf, extentOf, plainAngle, turned, union } from './geometry';
import { isJoin, textSize, type Box, type Point, type Shape } from './model';
import { shapedBy, type PathPart } from './path';

type ById = Map<string, Shape>;

export const moved = (s: Shape, dx: number, dy: number): Shape => ({
	...s,
	box: { ...s.box, x: s.box.x + dx, y: s.box.y + dy }
});

/** A line between two points, joined to the shapes given. */
export function lineThrough(
	s: Shape,
	a: Point,
	b: Point,
	fromId: string | null,
	toId: string | null
): Shape {
	const box = boxOf([a, b]);
	return {
		...s,
		box,
		points: [a, b].map((p) => [p[0] - box.x, p[1] - box.y]),
		fromId,
		toId
	};
}

/** A line whose ends are taken somewhere else. */
function carried(s: Shape, byId: ById, to: (p: Point) => Point): Shape {
	const { a, b } = endsOf(s, byId);
	return lineThrough(s, to(a), to(b), s.fromId, s.toId);
}

/** The box that a shape fills when a box around it goes from one place to another. */
function mapBox(b: Box, from: Box, to: Box): Box {
	const kx = from.w > 0 ? to.w / from.w : 1;
	const ky = from.h > 0 ? to.h / from.h : 1;
	return { x: to.x + (b.x - from.x) * kx, y: to.y + (b.y - from.y) * ky, w: b.w * kx, h: b.h * ky };
}

/** Lines drawn by hand before they could be sized have no frame: it is the box they were drawn in. */
const framed = (s: Shape): Shape =>
	(s.kind === 'pen' || s.kind === 'path') && !s.style.frame
		? { ...s, style: { ...s.style, frame: [s.box.w, s.box.h] } }
		: s;

export const sized = (s: Shape, box: Box): Shape => ({ ...framed(s), box });

/** Whether shapes can be made wider without being made taller: not ones that are aslant. */
export const stretches = (shapes: Shape[]) =>
	shapes.every((s) => isJoin(s.kind) || (s.style.turn ?? 0) % 90 === 0);

/** Shapes that together fill another box, their words with them. */
export function scaled(shapes: Shape[], byId: ById, from: Box, to: Box): Shape[] {
	const [kx, ky] = [from.w > 0 ? to.w / from.w : 1, from.h > 0 ? to.h / from.h : 1];
	const k = Math.sqrt(kx * ky) || 1;
	const isOne = shapes.length === 1;
	return shapes.map((s) => {
		if (isJoin(s.kind))
			return carried(s, byId, ([x, y]) => {
				const b = mapBox({ x, y, w: 0, h: 0 }, from, to);
				return [b.x, b.y];
			});
		const c = center(s.box);
		const mid = mapBox({ x: c[0], y: c[1], w: 0, h: 0 }, from, to);
		const turn = s.style.turn ?? 0;
		const [fw, fh] = turn % 180 === 0 ? [kx, ky] : turn % 90 === 0 ? [ky, kx] : [k, k];
		const [w, h] = [s.box.w * fw, s.box.h * fh];
		const next = sized(s, { x: mid.x - w / 2, y: mid.y - h / 2, w, h });
		if (isOne || s.kind !== 'text' || k === 1) return next;
		const px = Math.round(Math.min(400, Math.max(4, textSize(s) * k)) * 10) / 10;
		return { ...next, style: { ...next.style, px } };
	});
}

export function turnedAll(shapes: Shape[], byId: ById, about: Point, degrees: number): Shape[] {
	return shapes.map((s) => {
		if (isJoin(s.kind)) return carried(s, byId, (p) => turned(p, about, degrees));
		const [x, y] = turned(center(s.box), about, degrees);
		return withTurn(
			{ ...s, box: { ...s.box, x: x - s.box.w / 2, y: y - s.box.h / 2 } },
			(s.style.turn ?? 0) + degrees
		);
	});
}

/** A shape turned to an angle about its middle. */
export function withTurn(s: Shape, degrees: number): Shape {
	const style = { ...s.style };
	const turn = plainAngle(degrees);
	if (turn) style.turn = turn;
	else delete style.turn;
	return { ...s, style };
}

/** The place in a shape, as it is before it is turned and flipped, of a point in the drawing; or back. */
export function inShape(s: Shape, p: Point, back = false): Point {
	const c = center(s.box);
	const flip = ([x, y]: Point): Point => [
		s.style.flipX ? 2 * c[0] - x : x,
		s.style.flipY ? 2 * c[1] - y : y
	];
	const turn = s.style.turn ?? 0;
	return back ? turned(flip(p), c, turn) : flip(turned(p, c, -turn));
}

/** A path with other points. Those that did not move stay where they are, also when it is turned. */
export function reshaped(s: Shape, parts: PathPart[]): Shape {
	const next = shapedBy(s, parts);
	const c = center(next.box);
	const [x, y] = inShape(s, c, true);
	return moved(next, x - c[0], y - c[1]);
}

/** Shapes as a mirror beside or below them shows them. */
export function flipped(shapes: Shape[], byId: ById, across: boolean): Shape[] {
	const all = union(shapes.map((s) => extentOf(s, byId)));
	if (!all) return shapes;
	const [mx, my] = center(all);
	const to = ([x, y]: Point): Point => (across ? [2 * mx - x, y] : [x, 2 * my - y]);
	return shapes.map((s) => {
		if (isJoin(s.kind)) return carried(s, byId, to);
		const [x, y] = to(center(s.box));
		const next = withTurn(
			{ ...s, box: { ...s.box, x: x - s.box.w / 2, y: y - s.box.h / 2 } },
			-(s.style.turn ?? 0)
		);
		const axis = across ? 'flipX' : 'flipY';
		if (next.style[axis]) delete next.style[axis];
		else next.style[axis] = true;
		return next;
	});
}

/**
 * A shape sized by one of its handles, which is dragged by `by`. The side across stays where
 * it is, also when the shape is turned. `keep` holds its proportions.
 */
export function pulled(
	box: Box,
	turn: number,
	handle: string,
	by: Point,
	{ keep = false, least = 1, snap = (n: number) => n } = {}
): Box {
	const [dx, dy] = turned(by, [0, 0], -turn);
	let [x0, y0, x1, y1] = [box.x, box.y, box.x + box.w, box.y + box.h];
	const [west, east] = [handle.includes('w'), handle.includes('e')];
	const [north, south] = [handle.includes('n'), handle.includes('s')];
	const set = turn ? (n: number) => n : snap;
	if (east) x1 = Math.max(x0 + least, set(x1 + dx));
	if (west) x0 = Math.min(x1 - least, set(x0 + dx));
	if (south) y1 = Math.max(y0 + least, set(y1 + dy));
	if (north) y0 = Math.min(y1 - least, set(y0 + dy));
	if (keep && box.w > 0 && box.h > 0) {
		const [kx, ky] = [(x1 - x0) / box.w, (y1 - y0) / box.h];
		const k = (east || west) && (north || south) ? Math.max(kx, ky) : east || west ? kx : ky;
		const [w, h] = [box.w * k, box.h * k];
		if (west) x0 = x1 - w;
		else if (east) x1 = x0 + w;
		else [x0, x1] = [(x0 + x1 - w) / 2, (x0 + x1 + w) / 2];
		if (north) y0 = y1 - h;
		else if (south) y1 = y0 + h;
		else [y0, y1] = [(y0 + y1 - h) / 2, (y0 + y1 + h) / 2];
	}
	const next = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
	if (!turn) return next;
	const [cx, cy] = turned(center(next), center(box), turn);
	return { ...next, x: cx - next.w / 2, y: cy - next.h / 2 };
}

/** The box a shape goes in to fill the box around it once turned: what its place and size are in numbers. */
export const placed = (s: Shape): Box => around(s.box, s.style.turn);

export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

/** How far each of some boxes goes for all of them to line up. */
export function alignBy(boxes: Box[], how: Alignment): Point[] {
	const all = union(boxes);
	if (!all) return [];
	return boxes.map((b) => {
		switch (how) {
			case 'left':
				return [all.x - b.x, 0];
			case 'right':
				return [all.x + all.w - b.x - b.w, 0];
			case 'center':
				return [all.x + all.w / 2 - b.x - b.w / 2, 0];
			case 'top':
				return [0, all.y - b.y];
			case 'bottom':
				return [0, all.y + all.h - b.y - b.h];
			case 'middle':
				return [0, all.y + all.h / 2 - b.y - b.h / 2];
		}
	});
}

/** How far each goes for the room between them to be even. The outermost two stay. */
export function spaceBy(boxes: Box[], across: boolean): Point[] {
	const [at, long] = across ? (['x', 'w'] as const) : (['y', 'h'] as const);
	if (boxes.length < 3) return boxes.map(() => [0, 0]);
	const order = boxes.map((_, i) => i).sort((a, b) => boxes[a][at] - boxes[b][at] || a - b);
	const all = union(boxes)!;
	const gap = (all[long] - boxes.reduce((n, b) => n + b[long], 0)) / (boxes.length - 1);
	const by: Point[] = boxes.map(() => [0, 0]);
	let pos = all[at];
	for (const i of order) {
		const d = pos - boxes[i][at];
		by[i] = across ? [d, 0] : [0, d];
		pos += boxes[i][long] + gap;
	}
	return by;
}
