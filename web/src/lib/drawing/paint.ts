// The SVG each shape draws as. The note's view, the editor and the pictures saved all draw
// through here, so they never differ. All of it is written from numbers, names that are
// known, colors that were checked and text that is escaped: nothing stored gets in as it is.
import { boundsOf, center, endsOf, fmt, routeOf } from './geometry';
import {
	FILL_TOKENS,
	FILLS,
	FONTS,
	isHex,
	isLine,
	STROKES,
	textSize,
	type Box,
	type Font,
	type Point,
	type Shape
} from './model';
import { cylinderRy, outline, PAD, textRoom } from './outlines';
import { dOf, lengthOf, partsOf, piecesOf, type PathPart } from './path';
import { lineHeight, wrapText, type Measure } from './text';
import { treeOf, type Item } from './tree';

export interface Paint {
	/** A token's color: var(--token) in the app, its value in a picture. */
	color: (token: string) => string;
	measure: Measure;
	/** The font text is drawn in. */
	font: string;
	/** The others text can be in. */
	fonts?: Partial<Record<Font, string>>;
	/** Where a picture is; or its contents, in a picture of its own. */
	image: (id: string) => string | null;
}

export const TEXT_TOKEN = 'diagram-text';

/** Every token a drawing's colors may name, for a picture in fixed colors. */
export const DRAWING_TOKENS = [
	'diagram-node-bg',
	'diagram-node-border',
	'diagram-text',
	'diagram-line',
	'diagram-note-bg',
	'surface-0',
	...FILLS.map((f) => FILL_TOKENS[f]),
	...STROKES.map((s) => `chart-series-${s}`)
];

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
	(list as readonly unknown[]).includes(v);

/** The token a shape is filled with, its own color, or null for none. */
export function fillToken(s: Shape): string | null {
	if (s.kind === 'text' || isLine(s.kind) || s.kind === 'image') return null;
	const fill = s.style.fill;
	if (fill === 'none') return null;
	if (isHex(fill)) return fill;
	if (oneOf(FILLS, fill)) return FILL_TOKENS[fill];
	if (s.kind === 'path') return null;
	return s.kind === 'sticky' ? 'diagram-note-bg' : 'diagram-node-bg';
}

/** The token a shape's edge or line is drawn in, its own color, or null for none. */
export function strokeToken(s: Shape): string | null {
	const stroke = s.style.stroke;
	if (stroke === 'none') return null;
	if (isHex(stroke)) return stroke;
	if (oneOf(STROKES, stroke)) return `chart-series-${stroke}`;
	if (s.kind === 'text' || s.kind === 'sticky' || s.kind === 'image') return null;
	return isLine(s.kind) || s.kind === 'path' ? 'diagram-line' : 'diagram-node-border';
}

export const esc = (s: string) =>
	s
		// What XML has no way to write.
		.replace(
			// eslint-disable-next-line no-control-regex
			/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
			''
		)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');

const colorOf = (c: string | null, p: Paint) =>
	c === null ? 'none' : isHex(c) ? c.toLowerCase() : p.color(c);

/** How thick a shape's line is. */
export const lineWidth = (s: Shape) =>
	s.style.width ?? (s.kind === 'pen' ? 2.5 : isLine(s.kind) || s.kind === 'path' ? 2 : 1.5);

/** The most dashes a line is drawn with. A browser stands still over millions of them. */
const MAX_DASHES = 10_000;
/** The dashes of an outline about so long. One whose dashes could not be seen is a plain line. */
function dashOf(s: Shape, length = 2 * (s.box.w + s.box.h)): string {
	// As thick a line's dashes are longer.
	const k = Math.max(1, (s.style.width ?? 0) / 3);
	const { dash, dashes: own } = s.style;
	const usual = dash === 'dashed' ? [8 * k, 6 * k] : dash === 'dotted' ? [2 * k, 5 * k] : [];
	const list = own?.length ? own : usual;
	const sum = list.reduce((a, b) => a + b, 0);
	if (sum < 1 || (length / sum) * list.length > MAX_DASHES) return '';
	return ` stroke-dasharray="${list.map(fmt).join(' ')}"`;
}

/** The ends and corners of a line that was given its own. */
function capsOf(s: Shape): string {
	const { cap, join } = s.style;
	return (
		(cap === 'round' || cap === 'square' ? ` stroke-linecap="${cap}"` : '') +
		(join === 'round' || join === 'bevel' ? ` stroke-linejoin="${join}"` : '')
	);
}

/** An arrowhead at a point, pointing the way a line arrives there. */
function head(at: Point, dir: Point, size = 10): string {
	const [ux, uy] = dir;
	const back: Point = [at[0] - ux * size, at[1] - uy * size];
	const px = -uy * size * 0.5;
	const py = ux * size * 0.5;
	return `M${fmt(at[0])} ${fmt(at[1])}L${fmt(back[0] + px)} ${fmt(back[1] + py)}L${fmt(back[0] - px)} ${fmt(back[1] - py)}Z`;
}
const headSize = (s: Shape) =>
	s.style.width === undefined ? 10 : Math.max(8, 4 + s.style.width * 3);

/** The arrowheads of a path with open ends. */
function headsOf(s: Shape, parts: PathPart[], stroke: string): string {
	const [first, last] = [parts[0], parts.at(-1)];
	const toward = (a: Point, b: Point): Point => {
		const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
	};
	let out = '';
	if (s.style.end === 'arrow' && last && !last.closed && last.nodes.length > 1) {
		const p = piecesOf(last).at(-1)!;
		const from = p.straight ? p.from : p.c2[0] === p.to[0] && p.c2[1] === p.to[1] ? p.c1 : p.c2;
		out += `<path d="${head(p.to, toward(from, p.to), headSize(s))}" fill="${stroke}"/>`;
	}
	if (s.style.start === 'arrow' && first && !first.closed && first.nodes.length > 1) {
		const p = piecesOf(first)[0];
		const from = p.straight ? p.to : p.c1[0] === p.from[0] && p.c1[1] === p.from[1] ? p.c2 : p.c1;
		out += `<path d="${head(p.from, toward(from, p.from), headSize(s))}" fill="${stroke}"/>`;
	}
	return out;
}

function textSvg(s: Shape, p: Paint, room: Box): string {
	if (!s.text.trim()) return '';
	const size = textSize(s);
	const bold = !!s.style.bold;
	const lines = wrapText(s.text, room.w, size, bold, p.measure, s.style.font);
	const lh = lineHeight(size);
	const top = room.y + room.h / 2 - (lines.length * lh) / 2 + lh * 0.75;
	const align = s.style.align;
	const x = align === 'left' ? room.x : align === 'right' ? room.x + room.w : room.x + room.w / 2;
	const anchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
	const font = (oneOf(FONTS, s.style.font) && p.fonts?.[s.style.font]) || p.font;
	const attrs =
		`font-family="${esc(font)}" font-size="${fmt(size)}"` +
		(bold ? ' font-weight="600"' : '') +
		(s.style.italic ? ' font-style="italic"' : '');
	const tspans = lines
		.map((l, i) => `<tspan x="${fmt(x)}" y="${fmt(top + i * lh)}">${esc(l) || ' '}</tspan>`)
		.join('');
	const color = isHex(s.style.color) ? s.style.color : TEXT_TOKEN;
	return `<text ${attrs} text-anchor="${anchor}" fill="${colorOf(color, p)}">${tspans}</text>`;
}

const boxAttrs = (b: Box) =>
	`x="${fmt(b.x)}" y="${fmt(b.y)}" width="${fmt(b.w)}" height="${fmt(b.h)}"`;

/** A shape's outline and its words, before it is turned or flipped. */
function bare(s: Shape, byId: Map<string, Shape>, p: Paint, hit: boolean): [string, string] {
	const stroke = colorOf(strokeToken(s), p);
	const sw = fmt(lineWidth(s));
	const rule = s.style.rule === 'evenodd' ? ' fill-rule="evenodd"' : '';
	const painted = (length?: number) =>
		`fill="${colorOf(fillToken(s), p)}" stroke="${stroke}" stroke-width="${sw}"${dashOf(s, length)}${capsOf(s)}`;
	const paint = painted();
	const b = s.box;
	const words = () => textSvg(s, p, textRoom(s));
	switch (s.kind) {
		case 'rect':
		case 'sticky': {
			const rx = s.style.radius ?? (s.kind === 'sticky' ? 2 : s.style.rounded ? 10 : 2);
			return [`<rect ${boxAttrs(b)} rx="${fmt(rx)}" ${paint}/>`, words()];
		}
		case 'ellipse':
			return [
				`<ellipse cx="${fmt(b.x + b.w / 2)}" cy="${fmt(b.y + b.h / 2)}" rx="${fmt(b.w / 2)}" ry="${fmt(b.h / 2)}" ${paint}/>`,
				words()
			];
		case 'diamond': {
			const [cx, cy] = center(b);
			return [
				`<polygon points="${fmt(cx)},${fmt(b.y)} ${fmt(b.x + b.w)},${fmt(cy)} ${fmt(cx)},${fmt(b.y + b.h)} ${fmt(b.x)},${fmt(cy)}" ${paint}/>`,
				words()
			];
		}
		case 'cylinder': {
			const ry = cylinderRy(b);
			const rx = b.w / 2;
			const body = `M${fmt(b.x)} ${fmt(b.y + ry)}A${fmt(rx)} ${fmt(ry)} 0 0 0 ${fmt(b.x + b.w)} ${fmt(b.y + ry)}V${fmt(b.y + b.h - ry)}A${fmt(rx)} ${fmt(ry)} 0 0 1 ${fmt(b.x)} ${fmt(b.y + b.h - ry)}Z`;
			const lid = `M${fmt(b.x)} ${fmt(b.y + ry)}A${fmt(rx)} ${fmt(ry)} 0 0 1 ${fmt(b.x + b.w)} ${fmt(b.y + ry)}`;
			return [
				`<path d="${body}" ${paint}/><path d="${lid}" fill="none" stroke="${stroke}" stroke-width="${sw}"/>`,
				words()
			];
		}
		case 'text':
			return ['', words()];
		case 'image': {
			const href = s.imageId ? p.image(s.imageId) : null;
			if (!href)
				return [
					`<rect ${boxAttrs(b)} fill="none" stroke="${p.color('diagram-node-border')}" stroke-dasharray="4 4"/>`,
					''
				];
			return [
				`<image href="${esc(href)}" ${boxAttrs(b)} preserveAspectRatio="xMidYMid meet"/>`,
				''
			];
		}
		case 'pen': {
			const parts = partsOf(s);
			if (!parts.length) return ['', ''];
			const d = dOf(parts, fmt);
			return [
				(hit ? hitPath(d) : '') +
					`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${dashOf(s, lengthOf(parts))}/>`,
				''
			];
		}
		case 'path': {
			const parts = partsOf(s);
			if (!parts.length) return ['', ''];
			const d = dOf(parts, fmt);
			const paint = painted(lengthOf(parts));
			return [
				(hit ? hitPath(d) : '') + `<path d="${d}" ${paint}${rule}/>` + headsOf(s, parts, stroke),
				''
			];
		}
		case 'arrow':
		case 'line':
			return [joinSvg(s, byId, p, hit, stroke, sw), ''];
		case 'group':
		case 'layer':
			return ['', ''];
		default:
			return [`<path d="${outline(s.kind, b) ?? ''}" ${paint}/>`, words()];
	}
}

const hitPath = (d: string) =>
	`<path d="${d}" fill="none" stroke="transparent" stroke-width="14" class="hit"/>`;

function joinSvg(
	s: Shape,
	byId: Map<string, Shape>,
	p: Paint,
	hit: boolean,
	stroke: string,
	sw: string
): string {
	const ends = endsOf(s, byId);
	const r = routeOf(s, ends);
	const start = s.style.start ?? 'none';
	const end = s.style.end ?? (s.kind === 'arrow' ? 'arrow' : 'none');
	let out = hit ? hitPath(r.d) : '';
	const long = 2 * (Math.abs(ends.b[0] - ends.a[0]) + Math.abs(ends.b[1] - ends.a[1]));
	out += `<path d="${r.d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${dashOf(s, long)}/>`;
	if (end === 'arrow') out += `<path d="${head(ends.b, r.endDir, headSize(s))}" fill="${stroke}"/>`;
	if (start === 'arrow')
		out += `<path d="${head(ends.a, r.startDir, headSize(s))}" fill="${stroke}"/>`;
	if (s.text.trim()) {
		const size = textSize(s);
		const bold = !!s.style.bold;
		const w = Math.min(240, p.measure(s.text, size, bold, s.style.font) + PAD * 2);
		const lines = wrapText(s.text, w - PAD * 2, size, bold, p.measure, s.style.font);
		const h = lines.length * lineHeight(size) + PAD;
		const room = { x: r.mid[0] - w / 2, y: r.mid[1] - h / 2, w, h };
		out += `<rect ${boxAttrs(room)} rx="3" fill="${p.color('surface-0')}"/>`;
		out += textSvg(s, p, { x: room.x + PAD, y: room.y, w: w - PAD * 2, h });
	}
	return out;
}

/** How a shape is turned and flipped about its middle, as a transform. Words are turned and never flipped. */
export function transformOf(s: Shape, flipped = true): string {
	const [cx, cy] = center(s.box).map(fmt);
	const turn = s.style.turn;
	const [fx, fy] = flipped ? [s.style.flipX, s.style.flipY] : [];
	return (
		(turn ? `rotate(${fmt(turn)} ${cx} ${cy})` : '') +
		(fx || fy
			? `translate(${cx} ${cy})scale(${fx ? -1 : 1} ${fy ? -1 : 1})translate(${fmt(-center(s.box)[0])} ${fmt(-center(s.box)[1])})`
			: '')
	);
}

/**
 * One shape as SVG markup. Lines draw a wide clear path under them too
 * when asked (`hit`), for the editor to pick them by.
 */
export function shapeSvg(s: Shape, byId: Map<string, Shape>, p: Paint, hit = false): string {
	const [art, words] = bare(s, byId, p, hit);
	const wrap = (inner: string, attrs: string) =>
		inner && attrs ? `<g${attrs}>${inner}</g>` : inner;
	let out = art + words;
	if (!isLine(s.kind) || s.kind === 'pen') {
		const { turn, flipX, flipY } = s.style;
		if (flipX || flipY)
			out =
				wrap(art, ` transform="${transformOf(s)}"`) +
				wrap(words, turn ? ` transform="${transformOf(s, false)}"` : '');
		else if (turn) out = wrap(out, ` transform="${transformOf(s)}"`);
	}
	return wrap(out, opacityOf(s));
}

/** The attribute for how see-through something is, or nothing. */
export const opacityOf = (s: Shape) =>
	s.style.opacity === undefined || s.style.opacity >= 1
		? ''
		: ` opacity="${Math.round(s.style.opacity * 100) / 100}"`;

/** Shapes in the order they draw, lowest first, without those that are hidden. */
export const inOrder = (shapes: Shape[]): Shape[] => treeOf(shapes).shown;

/** The markup of all there is to see of a drawing, and the shapes in it. */
export function drawingBody(
	shapes: Shape[],
	p: Paint,
	named = false
): { body: string; shown: Shape[] } {
	const tree = treeOf(shapes);
	const byId = new Map(shapes.map((s) => [s.id, s]));
	const name = (s: Shape | null, kind: string) =>
		named && s
			? ` inkscape:label="${esc(s.style.name || kind)}"${s.kind === 'layer' ? ' inkscape:groupmode="layer"' : ''}`
			: '';
	const draw = (item: Item): string => {
		if (item.hidden) return '';
		const s = item.shape;
		if (s.kind !== 'group') return shapeSvg(s, byId, p);
		const inner = item.items.map(draw).join('');
		return inner && `<g${opacityOf(s)}${name(s, 'Group')}>${inner}</g>`;
	};
	const body = tree.layers
		.map((l, i) => {
			if (l.hidden) return '';
			const inner = l.items.map(draw).join('');
			return l.shape && inner
				? `<g${opacityOf(l.shape)}${name(l.shape, `Layer ${i + 1}`)}>${inner}</g>`
				: inner;
		})
		.join('');
	return { body, shown: tree.shown };
}

/** Whether a drawing has groups or layers, whose names a file of it keeps. */
const hasNames = (shapes: Shape[]) => shapes.some((s) => s.kind === 'group' || s.kind === 'layer');

/**
 * A whole drawing as an SVG file of its own, in the colors given. Without a background it can
 * be seen through.
 */
export function drawingSvg(
	shapes: Shape[],
	p: Paint,
	title: string,
	background: string | null
): string {
	const named = hasNames(shapes);
	const { body, shown } = drawingBody(shapes, p, named);
	const b = boundsOf(shown, 24, new Map(shapes.map((s) => [s.id, s])));
	return (
		`<svg xmlns="http://www.w3.org/2000/svg"${named ? ' xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"' : ''} viewBox="${fmt(b.x)} ${fmt(b.y)} ${fmt(b.w)} ${fmt(b.h)}" width="${Math.ceil(b.w)}" height="${Math.ceil(b.h)}" role="img">` +
		`<title>${esc(title || 'Drawing')}</title>` +
		(background ? `<rect ${boxAttrs(b)} fill="${esc(background)}"/>` : '') +
		body +
		'</svg>'
	);
}
