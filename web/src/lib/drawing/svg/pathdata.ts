// Reads the `d` of a path into lines and curves.
import type { Point } from '../model';
import type { PathNode, PathPart } from '../path';

const LETTERS = 'MmLlHhVvCcSsQqTtAaZz';
const TAKES: Record<string, number> = {
	M: 2,
	L: 2,
	H: 1,
	V: 1,
	C: 6,
	S: 4,
	Q: 4,
	T: 2,
	A: 7,
	Z: 0
};
const FARTHEST = 1e7;

/** Goes through a path's data once: its letters and numbers, and the flags of its arcs. */
class Reader {
	at = 0;
	constructor(readonly d: string) {}
	skip() {
		while (this.at < this.d.length) {
			const c = this.d.charCodeAt(this.at);
			if (c === 32 || c === 44 || (c >= 9 && c <= 13)) this.at++;
			else return;
		}
	}
	number(): number | null {
		this.skip();
		const { d } = this;
		const from = this.at;
		let at = from;
		if (d[at] === '+' || d[at] === '-') at++;
		const digits = () => {
			const i = at;
			while (at < d.length && d.charCodeAt(at) >= 48 && d.charCodeAt(at) <= 57) at++;
			return at > i;
		};
		let any = digits();
		if (d[at] === '.') {
			at++;
			any = digits() || any;
		}
		if (!any) return null;
		if (d[at] === 'e' || d[at] === 'E') {
			const e = at++;
			if (d[at] === '+' || d[at] === '-') at++;
			if (!digits()) at = e;
		}
		this.at = at;
		const n = Number(d.slice(from, at));
		return Number.isFinite(n) ? Math.min(FARTHEST, Math.max(-FARTHEST, n)) : null;
	}
	flag(): number | null {
		this.skip();
		const c = this.d[this.at];
		if (c !== '0' && c !== '1') return null;
		this.at++;
		return Number(c);
	}
}

/** The parts of a path, as far as it can be read: as browsers do, up to the first mistake. */
export function pathIn(d: string, most: number): PathPart[] | null {
	const parts: PathPart[] = [];
	const r = new Reader(d);
	let part: PathPart | null = null;
	let at: Point = [0, 0];
	let start: Point = [0, 0];
	let count = 0;
	/** The last handle, for the letters that go on from it. */
	let last: { cubic?: Point; quad?: Point } = {};
	let command = '';

	const begin = () => {
		if (!part) parts.push((part = { closed: false, nodes: [{ at }] }));
		return part;
	};
	const line = (to: Point) => {
		begin().nodes.push({ at: to });
		at = to;
	};
	const curve = (c1: Point, c2: Point, to: Point) => {
		const p = begin();
		const from = p.nodes.at(-1)!;
		if (c1[0] !== at[0] || c1[1] !== at[1]) from.after = c1;
		const node: PathNode = { at: to };
		if (c2[0] !== to[0] || c2[1] !== to[1]) node.before = c2;
		p.nodes.push(node);
		at = to;
	};
	const quad = (q: Point, to: Point) => {
		const third = (a: Point): Point => [
			a[0] + (q[0] - a[0]) * (2 / 3),
			a[1] + (q[1] - a[1]) * (2 / 3)
		];
		curve(third(at), third(to), to);
	};

	for (;;) {
		r.skip();
		if (r.at >= d.length) break;
		const c = d[r.at];
		if (LETTERS.includes(c)) {
			command = c;
			r.at++;
		} else if (!command || command === 'Z' || command === 'z') break;
		const kind = command.toUpperCase();
		if (!parts.length && kind !== 'M') break;
		const n: number[] = [];
		for (let i = 0; i < TAKES[kind]; i++) {
			const v = kind === 'A' && (i === 3 || i === 4) ? r.flag() : r.number();
			if (v === null) break;
			n.push(v);
		}
		if (n.length < TAKES[kind]) break;
		if (++count > most) return null;
		const isNear = command !== kind;
		const p = (i: number): Point => (isNear ? [at[0] + n[i], at[1] + n[i + 1]] : [n[i], n[i + 1]]);
		let next: typeof last = {};
		switch (kind) {
			case 'M': {
				at = start = p(0);
				part = null;
				begin();
				// More numbers after it are lines.
				command = isNear ? 'l' : 'L';
				break;
			}
			case 'L':
				line(p(0));
				break;
			case 'H':
				line([isNear ? at[0] + n[0] : n[0], at[1]]);
				break;
			case 'V':
				line([at[0], isNear ? at[1] + n[0] : n[0]]);
				break;
			case 'C': {
				const [c1, c2, to] = [p(0), p(2), p(4)];
				curve(c1, c2, to);
				next = { cubic: c2 };
				break;
			}
			case 'S': {
				const c1: Point = last.cubic ? [2 * at[0] - last.cubic[0], 2 * at[1] - last.cubic[1]] : at;
				const [c2, to] = [p(0), p(2)];
				curve(c1, c2, to);
				next = { cubic: c2 };
				break;
			}
			case 'Q': {
				const [q, to] = [p(0), p(2)];
				quad(q, to);
				next = { quad: q };
				break;
			}
			case 'T': {
				const q: Point = last.quad ? [2 * at[0] - last.quad[0], 2 * at[1] - last.quad[1]] : at;
				const to = p(0);
				quad(q, to);
				next = { quad: q };
				break;
			}
			case 'A': {
				const to = p(5);
				for (const [c1, c2, end] of arc(at, n[0], n[1], n[2], !!n[3], !!n[4], to))
					curve(c1, c2, end);
				if (at[0] !== to[0] || at[1] !== to[1]) line(to);
				break;
			}
			case 'Z':
				if (part) closes(part);
				at = start;
				part = null;
				break;
		}
		last = next;
	}
	return parts.filter((p) => p.nodes.length > 1 || p.closed);
}

/** Closes a part. A last point on top of the first is the first. */
function closes(part: PathPart) {
	part.closed = true;
	const [first, last] = [part.nodes[0], part.nodes.at(-1)!];
	if (part.nodes.length < 3) return;
	if (Math.abs(first.at[0] - last.at[0]) > 1e-6 || Math.abs(first.at[1] - last.at[1]) > 1e-6)
		return;
	part.nodes.pop();
	if (last.before) first.before = last.before;
}

/** An arc as curves, each a quarter of an ellipse at the most. */
export function arc(
	from: Point,
	rx: number,
	ry: number,
	degrees: number,
	large: boolean,
	sweep: boolean,
	to: Point
): [Point, Point, Point][] {
	[rx, ry] = [Math.abs(rx), Math.abs(ry)];
	if (!rx || !ry || (from[0] === to[0] && from[1] === to[1])) return [];
	const phi = (degrees * Math.PI) / 180;
	const [sin, cos] = [Math.sin(phi), Math.cos(phi)];
	const [dx, dy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
	const [x1, y1] = [cos * dx + sin * dy, -sin * dx + cos * dy];
	const over = (x1 / rx) ** 2 + (y1 / ry) ** 2;
	if (over > 1) [rx, ry] = [rx * Math.sqrt(over), ry * Math.sqrt(over)];
	const under = (rx * y1) ** 2 + (ry * x1) ** 2;
	const k =
		(large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * ry) ** 2 - under) / (under || 1));
	const [cx1, cy1] = [(k * rx * y1) / ry, (-k * ry * x1) / rx];
	const cx = cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2;
	const cy = sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2;
	const a0 = Math.atan2((y1 - cy1) / ry, (x1 - cx1) / rx);
	let sweepBy = Math.atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - a0;
	if (sweep && sweepBy < 0) sweepBy += 2 * Math.PI;
	if (!sweep && sweepBy > 0) sweepBy -= 2 * Math.PI;
	if (!Number.isFinite(sweepBy)) return [];
	const steps = Math.max(1, Math.ceil(Math.abs(sweepBy) / (Math.PI / 2) - 1e-9));
	const step = sweepBy / steps;
	const reach = (4 / 3) * Math.tan(step / 4);
	const on = (x: number, y: number): Point => [
		cx + rx * x * cos - ry * y * sin,
		cy + rx * x * sin + ry * y * cos
	];
	const out: [Point, Point, Point][] = [];
	for (let i = 0; i < steps; i++) {
		const [a, b] = [a0 + step * i, a0 + step * (i + 1)];
		out.push([
			on(Math.cos(a) - reach * Math.sin(a), Math.sin(a) + reach * Math.cos(a)),
			on(Math.cos(b) + reach * Math.sin(b), Math.sin(b) - reach * Math.cos(b)),
			i === steps - 1 ? to : on(Math.cos(b), Math.sin(b))
		]);
	}
	return out;
}
