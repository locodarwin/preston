// What a drawing and its shapes hold. Everything in this folder works on these and never on
// the app's own rows: host.ts is all it knows of the app.

/** Box shapes that take words and that lines can join. */
export const BOX_KINDS = [
	'rect',
	'ellipse',
	'diamond',
	'cylinder',
	'triangle',
	'parallelogram',
	'trapezoid',
	'pentagon',
	'hexagon',
	'octagon',
	'star',
	'cross',
	'cloud',
	'bubble',
	'arrow-block'
] as const;
export const SHAPE_KINDS = [
	...BOX_KINDS,
	'text',
	'sticky',
	'arrow',
	'line',
	'pen',
	'path',
	'image',
	// What holds others: each names the one it is in, in its style.
	'group',
	'layer'
] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

/** Shapes that join others, or are drawn by hand, rather than being boxes. */
export const LINE_KINDS: readonly ShapeKind[] = ['arrow', 'line', 'pen'];
export const isLine = (kind: ShapeKind) => LINE_KINDS.includes(kind);
/** The lines that join shapes. */
export const isJoin = (kind: ShapeKind) => kind === 'arrow' || kind === 'line';
export const holds = (kind: ShapeKind) => kind === 'group' || kind === 'layer';
/** Whether a line can be joined to it. */
export const joinable = (kind: ShapeKind) => !isLine(kind) && !holds(kind);
/** Whether words can be written in it. */
export const takesWords = (kind: ShapeKind) =>
	kind !== 'pen' && kind !== 'path' && kind !== 'image' && !holds(kind);

/** The grid shapes snap to, in the drawing's pixels. */
export const GRID = 8;
/** How near, in screen pixels, an edge or middle must come to snap to another's. */
export const SNAP_REACH = 6;
/** Groups and layers count too. */
export const MAX_SHAPES = 2_000;
export const MAX_TEXT = 2_000;
export const MAX_POINTS = 5_000;
export const MAX_NAME = 80;
/** How far from the middle a shape may be, and how large. */
export const FARTHEST = 1_000_000;

export type Side = 'top' | 'right' | 'bottom' | 'left';
export const SIDES: readonly Side[] = ['top', 'right', 'bottom', 'left'];
export type Point = [number, number];

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Fills are the theme's soft colors; lines the charts' colors. */
export const FILLS = ['yellow', 'green', 'blue', 'pink', 'gray'] as const;
/** The token each fill is drawn in: the colors highlights had while themes set them. */
export const FILL_TOKENS: Record<(typeof FILLS)[number], string> = {
	yellow: 'palette-yellow-soft',
	green: 'palette-green-soft',
	blue: 'palette-blue-soft',
	pink: 'palette-pink-soft',
	gray: 'surface-3'
};
export const STROKES = ['1', '2', '3', '4', '5', '6'] as const;

export const TEXT_SIZES = { s: 13, m: 16, l: 22 } as const;
export type TextSize = keyof typeof TEXT_SIZES;
export const MIN_PX = 4;
export const MAX_PX = 400;
export const ROUTES = ['straight', 'elbow', 'curved'] as const;
export type Route = (typeof ROUTES)[number];
export const DASHES = ['solid', 'dashed', 'dotted'] as const;
export type Dash = (typeof DASHES)[number];
export const FONTS = ['sans', 'serif', 'mono'] as const;
export type Font = (typeof FONTS)[number];
export type Align = 'left' | 'center' | 'right';

export interface ShapeStyle {
	/** A fill's name, `none`, or a color: #rrggbb, or #rrggbbaa for one that is see-through. */
	fill?: string;
	/** A line color's number, `none`, or a color. */
	stroke?: string;
	rounded?: boolean;
	bold?: boolean;
	italic?: boolean;
	size?: TextSize;
	route?: Route;
	start?: 'none' | 'arrow';
	end?: 'none' | 'arrow';
	dash?: Dash;
	fromSide?: Side;
	toSide?: Side;

	/** The group or layer it is in. Without one, or with one that is gone, it is in the first layer. */
	in?: string;
	name?: string;
	hidden?: boolean;
	locked?: boolean;
	/** On a layer: it holds all that names none. */
	base?: boolean;
	/** Degrees it is turned about its middle, clockwise. On a group, how far its shapes were turned together. */
	turn?: number;
	flipX?: boolean;
	flipY?: boolean;
	/** From 0, not to be seen, to 1. */
	opacity?: number;
	/** How thick its line is. */
	width?: number;
	/** How round a box's corners are. */
	radius?: number;
	/** A line's dashes and gaps, for one that is none of the usual. */
	dashes?: number[];
	cap?: 'round' | 'square';
	join?: 'round' | 'bevel';
	/** How a path that crosses itself is filled. */
	rule?: 'evenodd';
	/** The width and height a path's points were written for. They stretch with its box. */
	frame?: [number, number];

	align?: Align;
	/** The size of its words in pixels, in place of `size`. */
	px?: number;
	font?: Font;
	/** The color of its words. */
	color?: string;
}

export interface Shape {
	id: string;
	kind: ShapeKind;
	box: Box;
	/**
	 * A pen stroke's points, or a line's free ends, from the box's corner. A path's are its
	 * nodes (path.ts).
	 */
	points: number[][] | null;
	text: string;
	style: ShapeStyle;
	fromId: string | null;
	toId: string | null;
	imageId: string | null;
	sortKey: string;
}

export const textSize = (s: Shape): number =>
	s.style.px ??
	(s.style.size && Object.hasOwn(TEXT_SIZES, s.style.size)
		? TEXT_SIZES[s.style.size]
		: TEXT_SIZES[isLine(s.kind) ? 's' : 'm']);

const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
/** Whether a color is one of its own rather than a name for one of the theme's. */
export const isHex = (c: unknown): c is string => typeof c === 'string' && HEX.test(c);

const COLOR = /^(?:[a-z0-9-]{1,40}|#[0-9a-f]{6}(?:[0-9a-f]{2})?)$/i;
/**
 * A stored style without what can be no color, which is drawn as if there were none. An old row may
 * have one, and the server takes no change to the style with it in there.
 */
export function withRightColors<T extends object>(style: T): T {
	const out = { ...style } as Record<string, unknown>;
	for (const name of ['fill', 'stroke', 'color'])
		if (name in out && !(typeof out[name] === 'string' && COLOR.test(out[name]))) delete out[name];
	return out as T;
}

/** Whether a string is a name shapes can have in the list: something, on one line. */
export const cleanName = (name: string) =>
	[...name.replace(/[\s\p{Cc}]+/gu, ' ').trim()].slice(0, MAX_NAME).join('');

const finite = (v: unknown, min: number, max: number): number | undefined =>
	typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
const NUMBERS = {
	turn: [-360, 360],
	opacity: [0, 1],
	width: [0, 1000],
	radius: [0, 10_000],
	px: [MIN_PX, MAX_PX]
} as const;

/**
 * A style as it was stored, with its numbers held to what can be drawn. What this version
 * doesn't know stays in it, so that changing a shape keeps what a newer one wrote.
 */
export function readStyle(v: unknown): ShapeStyle {
	if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
	const style = withRightColors(v) as Record<string, unknown>;
	for (const [name, [min, max]] of Object.entries(NUMBERS)) {
		if (!(name in style)) continue;
		const n = finite(style[name], min, max);
		if (n === undefined) delete style[name];
		else style[name] = n;
	}
	for (const name of ['in', 'name', 'font'])
		if (name in style && typeof style[name] !== 'string') delete style[name];
	for (const name of ['dashes', 'frame'] as const) {
		const list = style[name];
		if (list === undefined) continue;
		const isRight =
			Array.isArray(list) &&
			list.length <= 16 &&
			list.every((n) => finite(n, 0, FARTHEST) === n) &&
			(name === 'dashes' || list.length === 2);
		if (!isRight) delete style[name];
	}
	return style as ShapeStyle;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A shape's box as stored, whatever was stored. */
export function readBox(v: unknown): Box {
	const b = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
	return { x: num(b.x), y: num(b.y), w: Math.max(0, num(b.w)), h: Math.max(0, num(b.h)) };
}

/** Points as stored: pairs, but for a path, whose nodes have handles and whose parts have heads. */
export function readPoints(v: unknown, kind: ShapeKind): number[][] | null {
	if (!Array.isArray(v)) return null;
	const out: number[][] = [];
	for (const p of v) {
		if (!Array.isArray(p)) continue;
		if (p.length === 2 || (kind === 'path' && (p.length === 1 || p.length === 6)))
			out.push(p.map(num));
	}
	return out;
}

/** A shape made of some of its parts. */
export const shapeFrom = (
	made: Pick<Shape, 'id' | 'kind' | 'box' | 'sortKey'> & Partial<Shape>
): Shape => ({
	points: null,
	text: '',
	style: {},
	fromId: null,
	toId: null,
	imageId: null,
	...made
});

/** Shapes by their own keys, lowest first. */
export const bySort = (a: Shape, b: Shape) =>
	a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1;
