// What shapes and drawings are called, in the list and by screen readers.
import { holds, isHex, isJoin, type Shape, type ShapeKind } from './model';

const NAMES: Record<ShapeKind, string> = {
	rect: 'Box',
	ellipse: 'Ellipse',
	diamond: 'Diamond',
	cylinder: 'Cylinder',
	triangle: 'Triangle',
	parallelogram: 'Parallelogram',
	trapezoid: 'Trapezoid',
	pentagon: 'Pentagon',
	hexagon: 'Hexagon',
	octagon: 'Octagon',
	star: 'Star',
	cross: 'Cross',
	cloud: 'Cloud',
	bubble: 'Speech bubble',
	'arrow-block': 'Wide arrow',
	text: 'Text',
	sticky: 'Sticky note',
	arrow: 'Arrow',
	line: 'Line',
	pen: 'Drawn line',
	path: 'Curve',
	image: 'Picture',
	group: 'Group',
	layer: 'Layer'
};

export const kindName = (k: ShapeKind) => NAMES[k];

const oneLine = (s: string) => s.trim().replace(/\s+/g, ' ');

/** The name a shape was given, or the words in it. */
export const ownName = (s: Shape) =>
	(typeof s.style.name === 'string' && oneLine(s.style.name)) || oneLine(s.text);

/** What a screen reader hears for a shape. */
export function shapeLabel(s: Shape, byId: Map<string, Shape>): string {
	const words = ownName(s);
	const named = (id: string | null) => {
		const o = id ? byId.get(id) : undefined;
		return o ? ownName(o) || kindName(o.kind).toLowerCase() : null;
	};
	if (isJoin(s.kind)) {
		const from = named(s.fromId);
		const to = named(s.toId);
		const joins =
			from && to ? ` from ${from} to ${to}` : from ? ` from ${from}` : to ? ` to ${to}` : '';
		return `${kindName(s.kind)}${joins}${words ? `, ${words}` : ''}`;
	}
	return words ? `${kindName(s.kind)}: ${words}` : kindName(s.kind);
}

/** What the list calls a shape: its name, its words, or what it is. */
export function listName(s: Shape, byId: Map<string, Shape>): string {
	const own = ownName(s);
	if (own) return own;
	return isJoin(s.kind) ? shapeLabel(s, byId) : kindName(s.kind);
}

export const count = (n: number, one: string, many = `${one}s`) =>
	`${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** What a drawing holds, in a sentence. */
export function drawingSummary(shapes: Shape[]): string {
	const all = shapes.filter((s) => !holds(s.kind));
	const lines = all.filter((s) => isJoin(s.kind)).length;
	const rest = all.length - lines;
	if (!all.length) return 'An empty drawing';
	return lines ? `${count(rest, 'shape')} and ${count(lines, 'line')}` : count(rest, 'shape');
}

/** A color as it is said. */
export const colorName = (c: string | undefined) =>
	c === undefined ? 'standard' : isHex(c) ? c.toLowerCase() : c;
