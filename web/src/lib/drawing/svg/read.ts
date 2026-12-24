// Opens an SVG file from anywhere as shapes that can be edited. What the editor can't take
// apart (gradients, filters, masks and the like) becomes a picture of its own, written anew by
// clean.ts: it looks as it did and can be moved, not edited. Nothing of the file itself is kept.
import { union } from '../geometry';
import {
	cleanName,
	FARTHEST,
	MAX_POINTS,
	MAX_PX,
	MAX_SHAPES,
	MAX_TEXT,
	MIN_PX,
	shapeFrom,
	type Box,
	type Point,
	type Shape,
	type ShapeStyle
} from '../model';
import { boundsOfParts, countOf, lengthOf, mapParts, shapedBy, type PathPart } from '../path';
import { lineHeight, type Measure } from '../text';
import { COSTS, DASHES, type Budget } from './budget';
import { Cleaner, type Data, type Source } from './clean';
import { urlIn, type Style } from './css';
import { fontOf, isBold, length, MAX_NESTED, share, SvgFile, type Removed } from './file';
import {
	boxInto,
	growth,
	moveBy,
	numbers,
	scaleBy,
	takenApart,
	through,
	times,
	transformIn,
	type Matrix
} from './matrix';
import { arc } from './pathdata';
import { isNode, SvgError, textIn, type Node } from './xml';

/** How many of what can't be taken apart are pictures of their own, before they are put together. */
export const MAX_PIECES = 60;
/** Groups deeper than this are taken out of the ones around them. */
const DEEP = 24;
/** The size that a very small or very large file is brought to, in the drawing's pixels. */
const [SMALLEST, LARGEST] = [320, 3000];

export interface Opened {
	/** Lowest first, groups and layers among them. A picture is named `picture:0` and so on. */
	shapes: Shape[];
	pictures: Data[];
	/** The box the file shows. */
	page: Box;
	/** What the file calls itself. */
	title: string;
	removed: Removed;
	/** How many parts can be moved but not edited. */
	pieces: number;
	/** Whether all of it is one picture, having more in it than a drawing holds. */
	whole: boolean;
}

interface Host {
	newId(): string;
	keyBetween(before: string | null, after: string | null): string;
	measure: Measure;
}

type Bare = Pick<Shape, 'kind' | 'box'> & Partial<Shape>;
type Found =
	| { is: 'shape'; shape: Bare }
	| { is: 'picture'; shape: Bare; data: Data }
	| { is: 'piece'; from: Source[]; box: Box; style: ShapeStyle }
	| { is: 'group'; layer: boolean; style: ShapeStyle; items: Found[]; from: Source };

const SKIPPED = new Set(
	`defs symbol linearGradient radialGradient pattern clipPath mask marker filter style script
	title desc metadata foreignObject animate animateTransform animateMotion animateColor set view
	cursor font`.split(/\s+/)
);
/** What draws a group or shape in a way the editor has none of. */
const EFFECTS = ['clip-path', 'mask', 'filter'] as const;

export function openSvg(text: string, host: Host): Opened {
	const file = new SvgFile(text);
	const reader = new Reader(file, host.measure);
	let found = reader.all();
	let whole = false;

	if (piecesIn(found) > MAX_PIECES) found = joined(found);
	if (piecesIn(found) > MAX_PIECES)
		found = joined(
			found.map((f) =>
				f.is === 'group' && f.layer
					? { ...f, items: joined(f.items.map((x) => reader.asPiece(x))) }
					: reader.asPiece(f)
			)
		);
	// One is for the paper under it, and one for a group around it.
	const own = new Set<string>();
	picturesIn(found, own);
	if (sizeOf(found) > MAX_SHAPES - 2 || piecesIn(found) + own.size > MAX_PIECES * 2) {
		found = [reader.wholeOf(file)];
		whole = true;
	}

	for (const f of found) layersOf(f, file.budget);

	const shapes: Shape[] = [];
	const pictures: Data[] = [];
	let key: string | null = null;
	const add = (bare: Bare, into: string | null, style?: ShapeStyle) => {
		const shape = shapeFrom({
			...bare,
			id: host.newId(),
			sortKey: (key = host.keyBetween(key, null)),
			style: { ...bare.style, ...style, ...(into && { in: into }) }
		});
		shapes.push(shape);
		return shape.id;
	};
	/** Where each picture is in the list: one that is shown many times is kept once. */
	const at = new Map<string, number>();
	const picture = (data: Data, box: Box, style: ShapeStyle, into: string | null) => {
		const same = data.svg ?? data.base64;
		const i = at.get(same) ?? pictures.push(data) - 1;
		at.set(same, i);
		add({ kind: 'image', box, imageId: `picture:${i}` }, into, style);
	};
	const put = (f: Found, into: string | null) => {
		if (f.is === 'shape') add(f.shape, into);
		else if (f.is === 'picture') picture(f.data, f.shape.box, f.shape.style ?? {}, into);
		else if (f.is === 'piece') {
			const { x, y, w, h } = f.box;
			const svg = new Cleaner(file).piece(f.from, [x, y, w, h]);
			picture({ type: 'image/svg+xml', base64: '', svg }, f.box, f.style, into);
		} else {
			const at = { x: 0, y: 0, w: 0, h: 0 };
			const id = add({ kind: f.layer ? 'layer' : 'group', box: at }, into, f.style);
			for (const i of f.items) put(i, id);
		}
	};
	for (const f of layered(found)) put(f, null);
	return {
		...{ shapes, pictures, whole, page: reader.page, title: reader.title },
		removed: file.removed,
		pieces: piecesIn(found)
	};
}

/** Counts groups that are seen through: each is drawn by itself first. The box of what is in it. */
function layersOf(f: Found, budget: Budget): Box | null {
	if (f.is !== 'group') return f.is === 'piece' ? f.box : f.shape.box;
	const box = union(f.items.map((i) => layersOf(i, budget)).filter((b) => b !== null));
	if (box && (f.style.opacity ?? 1) < 1)
		budget.paint(COSTS.opacity * Math.min(20, Math.max(0.02, (box.w * box.h) / 1e6)));
	return box;
}

const piecesIn = (found: Found[]): number =>
	found.reduce((n, f) => n + (f.is === 'piece' ? 1 : f.is === 'group' ? piecesIn(f.items) : 0), 0);
function picturesIn(found: Found[], into: Set<string>) {
	for (const f of found)
		if (f.is === 'picture') into.add(f.data.base64);
		else if (f.is === 'group') picturesIn(f.items, into);
}
const sizeOf = (found: Found[]): number =>
	found.reduce((n, f) => n + 1 + (f.is === 'group' ? sizeOf(f.items) : 0), 0);

/** Puts pieces that are next to each other together. */
function joined(found: Found[]): Found[] {
	const out: Found[] = [];
	for (const f of found) {
		const last = out.at(-1);
		if (f.is === 'piece' && last?.is === 'piece' && !f.style.hidden === !last.style.hidden) {
			out[out.length - 1] = {
				is: 'piece',
				from: [...last.from, ...f.from],
				box: union([last.box, f.box])!,
				style: last.style.hidden ? { hidden: true } : {}
			};
		} else out.push(f.is === 'group' ? { ...f, items: joined(f.items) } : f);
	}
	return out;
}

/** Where some of a file is layers, all of it is: what is between them gets layers of its own. */
function layered(found: Found[]): Found[] {
	if (!found.some((f) => f.is === 'group' && f.layer)) return found;
	const out: Found[] = [];
	let loose: Found[] = [];
	const settle = () => {
		if (loose.length)
			out.push({
				...{ is: 'group', layer: true, items: loose, from: null as never },
				style: { name: `Layer ${out.length + 1}` }
			});
		loose = [];
	};
	for (const f of found) {
		if (f.is === 'group' && f.layer) {
			settle();
			out.push(f);
		} else loose.push(f);
	}
	settle();
	return out;
}

class Reader {
	page: Box = { x: 0, y: 0, w: 0, h: 0 };
	title = '';
	readonly #file: SvgFile;
	readonly #measure: Measure;
	#nested = 0;
	readonly #names = new Map<Node, string>();

	constructor(file: SvgFile, measure: Measure) {
		this.#file = file;
		this.#measure = measure;
	}

	all(): Found[] {
		const { root } = this.#file;
		this.title = titleOf(root);
		const [w, h] = ['width', 'height'].map((k) => length(root.attrs.get(k)) ?? 0);
		const view = this.#file.view(root);
		const isView = view.length === 4 && view[2] > 0 && view[3] > 0;
		const box = isView ? view : w > 0 && h > 0 ? [0, 0, w, h] : null;
		const look = this.#file.look(root, new Map());
		const start = moveBy(0, 0);
		let shown = box;
		if (!shown) {
			const b = union(this.#boxes(root, start, look));
			shown = b && b.w + b.h > 0 ? [b.x, b.y, b.w, b.h] : [0, 0, 300, 150];
		}
		const long = Math.max(shown[2], shown[3]);
		const natural = isView && w > 0 && h > 0 ? Math.max(w, h) : long;
		const k = Math.min(LARGEST, Math.max(SMALLEST, natural)) / long;
		this.page = { x: 0, y: 0, w: shown[2] * k, h: shown[3] * k };
		const m = times(scaleBy(k, k), moveBy(-shown[0], -shown[1]));
		return this.#children(root, m, look, 0);
	}

	/** All of the file as one picture. */
	wholeOf(file: SvgFile): Found {
		const { root } = file;
		const view = file.view(root);
		const box = view.length === 4 ? view : [0, 0, this.page.w, this.page.h];
		const m = times(scaleBy(this.page.w / box[2], this.page.h / box[3]), moveBy(-box[0], -box[1]));
		const from = root.children
			.filter(isNode)
			.filter((n) => !SKIPPED.has(n.name))
			.map((node) => ({ node, matrix: m, around: file.look(root, new Map()) }));
		return { is: 'piece', from, box: this.page, style: {} };
	}

	asPiece(f: Found): Found {
		if (f.is !== 'group' || !piecesIn(f.items)) return f;
		const box = union(this.#boxes(f.from.node, f.from.matrix, f.from.around));
		if (!box) return f;
		const { name, hidden } = f.style;
		return {
			...{ is: 'piece', from: [f.from], box: roomy(box) },
			style: { ...(name && { name }), ...(hidden && { hidden }) }
		};
	}

	#children(node: Node, m: Matrix, look: Style, deep: number): Found[] {
		const out: Found[] = [];
		for (const child of node.children) {
			if (!isNode(child)) continue;
			const found = this.#one(child, m, look, deep);
			out.push(...found);
			// Of a switch, the first that can be drawn.
			if (node.name === 'switch' && found.length) break;
		}
		return out;
	}

	#one(node: Node, outer: Matrix, around: Style, deep: number): Found[] {
		if (SKIPPED.has(node.name) || node.name[0] === '?' || this.#nested > MAX_NESTED) return [];
		this.#file.visit(node);
		this.#nested++;
		try {
			return this.#read(node, outer, around, deep);
		} finally {
			this.#nested--;
		}
	}

	#read(node: Node, outer: Matrix, around: Style, deep: number): Found[] {
		const file = this.#file;
		const look = file.look(node, around);
		const m = times(outer, transformOf(node, look));
		const opacity = share(look.get('opacity'));
		const isHidden = look.get('display') === 'none';
		const name = this.#nameOf(node);
		const style: ShapeStyle = {
			...(name && { name }),
			...(isHidden && { hidden: true }),
			...(opacity < 1 && { opacity: Math.round(opacity * 1000) / 1000 })
		};
		const source: Source = { node, matrix: outer, around };
		const piece = (): Found[] => {
			const box = union(this.#boxes(node, outer, around));
			if (!box) return [];
			// Its opacity is in it.
			const { opacity: _in, ...rest } = style;
			void _in;
			return [{ is: 'piece', from: [source], box: roomy(box), style: rest }];
		};
		if (this.#hasEffect(look, m)) return piece();

		switch (node.name) {
			case 'g':
			case 'a':
			case 'svg':
			case 'switch':
			case 'use': {
				let items: Found[];
				if (node.name === 'use') {
					const target = file.target(node);
					if (!target) return [];
					const inner = this.#usedAt(node, target, m);
					items =
						target.name === 'symbol'
							? this.#children(target, inner, file.look(target, look), deep + 1)
							: this.#one(target, inner, look, deep + 1);
				} else {
					const inner = node.name === 'svg' ? this.#nestedAt(node, m) : m;
					items = this.#children(node, inner, look, deep + 1);
				}
				if (!items.length) return [];
				const isLayer =
					deep === 0 &&
					node.name === 'g' &&
					(node.attrs.get('inkscape:groupmode') === 'layer' ||
						/^layer[_ -]?\w{0,3}$/i.test(node.attrs.get('id') ?? ''));
				if (!isLayer) {
					const isPlain = !Object.keys(style).length;
					if (isPlain && (items.length === 1 || deep > DEEP)) return items;
					if (deep > DEEP) return piece();
				}
				return [{ is: 'group', layer: isLayer, style, items, from: source }];
			}
			case 'image': {
				const data = file.picture(node);
				if (!data || look.get('visibility') === 'hidden') return [];
				const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => this.#length(node, k, look));
				const fit = (node.attrs.get('preserveAspectRatio') ?? '').trim();
				if (!w || !h || (fit && !/^xMidYMid(\s+meet)?$/.test(fit))) return piece();
				const placed = put({ x, y, w, h }, m);
				if (!placed) return piece();
				return [
					{
						...{ is: 'picture', data },
						shape: { kind: 'image', box: placed.box, style: { ...style, ...placed.style } }
					}
				];
			}
			case 'text': {
				if (look.get('visibility') === 'hidden' || !textIn(node).trim()) return [];
				return this.#text(node, m, look, style, source) ?? piece();
			}
		}
		return this.#drawn(node, m, look, style) ?? piece();
	}

	#nameOf(node: Node): string {
		let name = this.#names.get(node);
		if (name === undefined) this.#names.set(node, (name = nameOf(node)));
		return name;
	}

	/** Whether something is drawn in a way that shapes have none of. */
	#hasEffect(look: Style, m: Matrix): boolean {
		for (const k of EFFECTS) {
			const v = look.get(k);
			if (!v || v === 'none') continue;
			const target = this.#file.ids.get(urlIn(v) ?? '');
			// A cut around all that the file shows cuts nothing.
			if (k === 'clip-path' && target && this.#cutsNothing(target, m)) continue;
			if (target || !/url/i.test(v)) return true;
		}
		const blend = look.get('mix-blend-mode');
		return !!blend && blend !== 'normal';
	}

	#cutsNothing(clip: Node, m: Matrix): boolean {
		this.#file.visit(clip);
		const inside = clip.children.filter(isNode).filter((n) => n.name !== 'title');
		const [rect] = inside;
		if (inside.length !== 1 || rect.name !== 'rect' || clip.attrs.get('clipPathUnits'))
			return false;
		const at = times(
			m,
			times(transformIn(clip.attrs.get('transform')), transformOf(rect, new Map()))
		);
		const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => length(rect.attrs.get(k)) ?? 0);
		const placed = put({ x, y, w, h }, at);
		if (!placed || placed.style.turn) return false;
		const { box } = placed;
		const slack = Math.max(this.page.w, this.page.h) * 0.01;
		return (
			box.x <= slack &&
			box.y <= slack &&
			box.x + box.w >= this.page.w - slack &&
			box.y + box.h >= this.page.h - slack
		);
	}

	/** A length on a shape. A percentage is of the page, in the file's own pixels. */
	#length(node: Node, k: string, look: Style): number {
		const view = this.#file.view(this.#file.root);
		const across = /^(x|cx|rx|width|x1|x2)$/.test(k);
		const whole =
			(across ? view[2] : view[3]) ??
			length(this.#file.root.attrs.get(across ? 'width' : 'height')) ??
			0;
		return length(node.attrs.get(k), whole, Number(look.get('font-size') ?? 16)) ?? 0;
	}

	/** Where a part is that is used again. */
	#usedAt(node: Node, target: Node, m: Matrix): Matrix {
		const at = times(m, moveBy(length(node.attrs.get('x')) ?? 0, length(node.attrs.get('y')) ?? 0));
		return target.name === 'symbol' ? this.#fitted(target, node, at) : at;
	}
	#nestedAt(node: Node, m: Matrix): Matrix {
		const at = times(m, moveBy(length(node.attrs.get('x')) ?? 0, length(node.attrs.get('y')) ?? 0));
		return this.#fitted(node, node, at);
	}
	/** What has a viewBox fills the room it is given with it. */
	#fitted(node: Node, room: Node, m: Matrix): Matrix {
		const view = this.#file.view(node);
		if (view.length < 4 || view[2] <= 0 || view[3] <= 0) return m;
		const none: Style = new Map();
		const size = (k: 'width' | 'height', whole: number) =>
			this.#length(room, k, none) || this.#length(node, k, none) || whole;
		return times(
			m,
			boxInto(
				view,
				size('width', view[2]),
				size('height', view[3]),
				node.attrs.get('preserveAspectRatio')
			)
		);
	}

	/** What a shape is, as a box or an ellipse where it is one, or by its outline. */
	#outline(
		node: Node,
		look: Style
	): { box?: Box; rx?: number; round?: true; parts: PathPart[] } | null {
		const n = (k: string) => this.#length(node, k, look);
		switch (node.name) {
			case 'rect': {
				const box = { x: n('x'), y: n('y'), w: n('width'), h: n('height') };
				if (box.w <= 0 || box.h <= 0) return { parts: [] };
				let [rx, ry] = [n('rx'), n('ry')];
				if (!node.attrs.has('rx')) rx = ry;
				if (!node.attrs.has('ry')) ry = rx;
				rx = Math.min(Math.max(0, rx), box.w / 2);
				ry = Math.min(Math.max(0, ry), box.h / 2);
				const parts = [rounded(box, rx, ry)];
				return Math.abs(rx - ry) < 1e-6 ? { box, rx, parts } : { parts };
			}
			case 'circle':
			case 'ellipse': {
				let [rx, ry] = node.name === 'circle' ? [n('r'), n('r')] : [n('rx'), n('ry')];
				if (node.name === 'ellipse' && !node.attrs.has('rx')) rx = ry;
				if (node.name === 'ellipse' && !node.attrs.has('ry')) ry = rx;
				if (rx <= 0 || ry <= 0) return { parts: [] };
				const box = { x: n('cx') - rx, y: n('cy') - ry, w: rx * 2, h: ry * 2 };
				return { box, round: true, parts: [rounded(box, rx, ry)] };
			}
			case 'line':
				return {
					parts: [
						{ closed: false, nodes: [{ at: [n('x1'), n('y1')] }, { at: [n('x2'), n('y2')] }] }
					]
				};
			case 'polyline':
			case 'polygon':
			case 'path': {
				const parts = this.#file.line(node);
				if (parts) this.#file.budget.work(countOf(parts));
				return parts && { parts };
			}
		}
		return { parts: [] };
	}

	/** A shape, nothing for one that can't be seen, or null for one that can't be taken apart. */
	#drawn(node: Node, m: Matrix, look: Style, more: ShapeStyle): Found[] | null {
		const outline = this.#outline(node, look);
		if (!outline) return null;
		if (!outline.parts.length || look.get('visibility') === 'hidden') return [];
		const [fill, stroke] = [this.#file.paint(look, 'fill'), this.#file.paint(look, 'stroke')];
		if (fill.from || stroke.from) return null;
		for (const k of ['marker-start', 'marker-mid', 'marker-end'])
			if (this.#file.ids.has(urlIn(look.get(k)) ?? '') && /line|path|poly/.test(node.name))
				return null;

		const size = growth(m);
		const isFixed = look.get('vector-effect') === 'non-scaling-stroke';
		const thick = this.#thickness(look) * (isFixed ? this.#scale() : size);
		const isDrawn = !!stroke.color && thick > 0;
		if (!fill.color && !isDrawn) return [];
		const kept = takenApart(m);
		// A line that is stretched one way only is thicker there.
		const uneven = kept ? Math.max(kept.kx, kept.ky) / Math.min(kept.kx, kept.ky) : 2;
		if (isDrawn && !isFixed && uneven > 1.25 && Math.abs(m[1]) + Math.abs(m[2]) + thick > 3)
			return null;

		const style: ShapeStyle = { ...more, fill: fill.color ?? 'none' };
		if (!isDrawn) style.stroke = 'none';
		else {
			style.stroke = stroke.color!;
			style.width = tidy(Math.min(1000, thick));
			const cap = look.get('stroke-linecap');
			if (cap === 'round' || cap === 'square') style.cap = cap;
			const join = look.get('stroke-linejoin');
			if (join === 'round' || join === 'bevel') style.join = join;
			const dashes = numbers(look.get('stroke-dasharray'), 17);
			if (dashes.length > 16) return null;
			if (dashes.some((n) => n > 0) && dashes.every((n) => n >= 0))
				style.dashes = dashes.map((n) =>
					tidy(Math.min(FARTHEST, n * (isFixed ? this.#scale() : size)))
				);
			const sum = (style.dashes ?? []).reduce((a, b) => a + b, 0);
			if (sum) {
				const many = ((lengthOf(outline.parts) * size) / sum) * dashes.length;
				this.#file.budget.paint(Math.min(10_000, many) / DASHES);
			}
			if (/^stroke/.test(look.get('paint-order') ?? '') && fill.color) return null;
		}

		const placed = outline.box && put(outline.box, m);
		if (placed && inReach(placed.box)) {
			const kind = outline.round ? 'ellipse' : 'rect';
			if (kind === 'rect') style.radius = tidy(Math.min(10_000, (outline.rx ?? 0) * size));
			return [
				{ is: 'shape', shape: { kind, box: placed.box, style: { ...style, ...placed.style } } }
			];
		}
		if (look.get('fill-rule') === 'evenodd') style.rule = 'evenodd';
		const parts = mapParts(outline.parts, (p) => through(m, p));
		if (countOf(parts) > MAX_POINTS) return null;
		if (!inReach(boundsOfParts(parts))) return [];
		const bare = shapeFrom({
			...{ id: '', kind: 'path', sortKey: '', style },
			box: { x: 0, y: 0, w: 0, h: 0 }
		});
		const { box, points, style: framed } = shapedBy(bare, parts);
		return [{ is: 'shape', shape: { kind: 'path', box, points, style: framed } }];
	}
	/** How wide the words in an element are at the most. Of a great many it is a guess. */
	#wide(node: Node, size: number): number {
		const words = textIn(node).replace(/\s+/g, ' ').trim();
		return words.length > MAX_TEXT ? words.length * size * 0.6 : this.#measure(words, size, true);
	}
	#thickness(look: Style): number {
		const v = look.get('stroke-width');
		return v === undefined
			? 1
			: Math.max(0, length(v, 0, Number(look.get('font-size') ?? 16)) ?? 1);
	}
	/** How much larger the file is in the drawing than it is by itself. */
	#scale(): number {
		const view = this.#file.view(this.#file.root);
		const w = length(this.#file.root.attrs.get('width')) ?? view[2];
		return w > 0 ? this.page.w / w : 1;
	}

	/** Words as shapes that can be written in, a line each where they are far apart. Null for any others. */
	#text(node: Node, m: Matrix, look: Style, more: ShapeStyle, from: Source): Found[] | null {
		const lines = this.#lines(node, look);
		if (!lines) return null;
		if (!lines.length) return [];
		const { look: own } = lines[0];
		const kept = takenApart(m);
		if (!kept || kept.flip || Math.abs(kept.kx / kept.ky - 1) > 0.02) return null;
		const [fill, stroke] = [this.#file.paint(own, 'fill'), this.#file.paint(own, 'stroke')];
		if (fill.from || stroke.from || (stroke.color && this.#thickness(own) > 0)) return null;
		if (!fill.color) return [];
		const px = Number(own.get('font-size') ?? 16) * kept.kx;
		if (px < MIN_PX || px > MAX_PX) return null;
		if (Math.abs(length(own.get('letter-spacing'), 0, 1) ?? 0) > px * 0.05) return null;
		if (/underline|through/.test(own.get('text-decoration') ?? '')) return null;
		const anchor = own.get('text-anchor');
		const align = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left';
		const font = fontOf(own.get('font-family'));
		const bold = isBold(own);
		const style: ShapeStyle = {
			px: tidy(px),
			color: fill.color,
			...(font !== 'sans' && { font }),
			...(align !== 'center' && { align }),
			...(bold && { bold }),
			...(/italic|oblique/.test(own.get('font-style') ?? '') && { italic: true }),
			...(kept.turn && { turn: kept.turn })
		};
		if (lines.some((l) => l.text.length > MAX_TEXT)) return null;
		const lh = lineHeight(px);
		const block = (some: typeof lines): Bare => {
			const text = some.map((l) => l.text).join('\n');
			const widest = Math.max(...some.map((l) => this.#measure(l.text, px, bold, font)));
			// A little room, as the same words are not as wide in every font.
			const w = widest * 1.04 + 4;
			const h = some.length * lh;
			const [ax, ay] = through(m, some[0].at);
			const dx = align === 'left' ? w / 2 : align === 'right' ? -w / 2 : 0;
			const dy = h / 2 - lh * 0.75;
			const a = (kept.turn * Math.PI) / 180;
			const [cx, cy] = [
				ax + dx * Math.cos(a) - dy * Math.sin(a),
				ay + dx * Math.sin(a) + dy * Math.cos(a)
			];
			return { kind: 'text', text, style, box: { x: cx - w / 2, y: cy - h / 2, w, h } };
		};
		const step = lh / kept.ky;
		const isBlock = lines.every(
			(l, i) =>
				!i ||
				(Math.abs(l.at[0] - lines[0].at[0]) < 0.5 &&
					Math.abs(l.at[1] - lines[i - 1].at[1] - step) < step * 0.12)
		);
		const blocks = isBlock ? [block(lines)] : lines.map((l) => block([l]));
		if (blocks.some((b) => b.text!.length > MAX_TEXT || !inReach(b.box))) return null;
		if (blocks.length === 1)
			return [{ is: 'shape', shape: { ...blocks[0], style: { ...style, ...more } } }];
		const items = blocks.map((shape): Found => ({ is: 'shape', shape }));
		return [{ is: 'group', layer: false, style: more, items, from }];
	}

	/** The lines of a text, or null for one whose letters are placed or look different one by one. */
	#lines(node: Node, look: Style): { at: Point; text: string; look: Style }[] | null {
		const lines: { at: Point; text: string; look: Style }[] = [];
		let at: Point = [0, 0];
		let isNew = true;
		let isRight = true;
		const looks = new Set<string>();
		const same = ['fill', 'font-size', 'font-weight', 'font-style', 'font-family', 'text-anchor'];
		const shift = (l: Style) => {
			const size = Number(l.get('font-size') ?? 16);
			const b = l.get('dominant-baseline') ?? l.get('alignment-baseline') ?? '';
			return /central|middle/.test(b) ? size * 0.35 : /hanging|before/.test(b) ? size * 0.8 : 0;
		};
		const go = (n: Node, l: Style) => {
			this.#file.visit(n);
			for (const k of ['x', 'y', 'dx', 'dy']) {
				const list = (n.attrs.get(k) ?? '')
					.trim()
					.split(/[\s,]+/)
					.filter(Boolean);
				if (list.length > 1 && textIn(n).trim().length > 1) isRight = false;
			}
			if (['rotate', 'textLength'].some((k) => n.attrs.has(k)) || l.get('baseline-shift'))
				isRight = false;
			const font = Number(l.get('font-size') ?? 16);
			const v = (k: string) => {
				const first = (n.attrs.get(k) ?? '').trim().split(/[\s,]+/)[0];
				return length(first, 0, font);
			};
			const [x, y, dx, dy] = [v('x'), v('y'), v('dx'), v('dy')];
			if (x !== null || y !== null || dy) {
				const isLater = !!lines.at(-1)?.text.trim();
				// Moved up or down without a new start: letters beside each other, not a line.
				if (isLater && x === null) isRight = false;
				isNew = true;
			} else if (dx && lines.at(-1)?.text.trim()) isRight = false;
			at = [(x ?? at[0]) + (dx ?? 0), (y ?? at[1]) + (dy ?? 0)];
			const isKept =
				n.attrs.get('xml:space') === 'preserve' || /pre/.test(l.get('white-space') ?? '');
			for (const c of n.children) {
				if (!isRight) return;
				if (!isNode(c)) {
					const words = isKept ? c.replace(/[\n\r\t]/g, ' ') : c.replace(/\s+/g, ' ');
					if (!words.trim() && (isNew || !words)) continue;
					if (words.trim()) looks.add(same.map((k) => l.get(k) ?? '').join('|'));
					if (isNew) lines.push({ at: [at[0], at[1] + shift(l)], text: words, look: l });
					else lines.at(-1)!.text += words;
					isNew = false;
				} else if (c.name === 'tspan' || c.name === 'a') {
					const inner = this.#file.look(c, l);
					if (inner.get('display') !== 'none') go(c, inner);
				} else if (c.name === 'textPath' || c.name === 'use' || c.name === 'tref') isRight = false;
			}
		};
		go(node, look);
		if (!isRight || looks.size > 1) return null;
		return lines.map((l) => ({ ...l, text: l.text.trim() })).filter((l) => l.text);
	}

	/** The boxes around what an element draws, for where a piece of the file is. */
	#boxes(node: Node, outer: Matrix, around: Style): Box[] {
		if (SKIPPED.has(node.name) || node.name[0] === '?' || this.#nested > MAX_NESTED) return [];
		this.#file.visit(node);
		this.#nested++;
		try {
			const look = this.#file.look(node, around);
			const m = node === this.#file.root ? outer : times(outer, transformOf(node, look));
			let boxes = this.#boxesIn(node, m, look);
			const cut = this.#file.ids.get(urlIn(look.get('clip-path')) ?? '');
			if (cut && boxes.length && !cut.attrs.get('clipPathUnits')) {
				const inner = times(m, transformIn(cut.attrs.get('transform')));
				const cuts = union(
					cut.children.filter(isNode).flatMap((c) => this.#boxes(c, inner, new Map()))
				);
				const all = union(boxes)!;
				const both = cuts && overlap(all, cuts);
				boxes = both ? [both] : [];
			}
			const filter = look.get('filter');
			if (filter && filter !== 'none' && boxes.length) {
				const b = union(boxes)!;
				boxes = [filtered(b, this.#file.ids.get(urlIn(filter) ?? ''), m)];
			}
			return boxes;
		} finally {
			this.#nested--;
		}
	}
	#boxesIn(node: Node, m: Matrix, look: Style): Box[] {
		switch (node.name) {
			case 'g':
			case 'a':
			case 'svg':
			case 'switch':
			case 'symbol': {
				const inner = node.name === 'svg' && node !== this.#file.root ? this.#nestedAt(node, m) : m;
				return node.children.filter(isNode).flatMap((c) => this.#boxes(c, inner, look));
			}
			case 'use': {
				const target = this.#file.target(node);
				if (!target) return [];
				const at = this.#usedAt(node, target, m);
				if (target.name !== 'symbol') return this.#boxes(target, at, look);
				const inner = this.#file.look(target, look);
				return target.children.filter(isNode).flatMap((c) => this.#boxes(c, at, inner));
			}
			case 'image': {
				const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => this.#length(node, k, look));
				return [boxed({ x, y, w: w || this.page.w, h: h || this.page.h }, m)];
			}
			case 'text': {
				const size = Number(look.get('font-size') ?? 16);
				const [x, y] = [this.#length(node, 'x', look), this.#length(node, 'y', look)];
				const w = this.#wide(node, size);
				const anchor = look.get('text-anchor');
				const left = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
				const out = [boxed({ x: left, y: y - size * 1.1, w, h: size * 1.5 }, m)];
				const further = (n: Node, l: Style) => {
					for (const c of n.children)
						if (isNode(c) && c.name === 'tspan') {
							this.#file.visit(c);
							const own = this.#file.look(c, l);
							const px = Number(own.get('font-size') ?? size);
							const at = [
								length(c.attrs.get('x'), 0, px) ?? x,
								length(c.attrs.get('y'), 0, px) ?? y
							];
							const long = this.#wide(c, px);
							out.push(
								boxed(
									{
										x: at[0] - (anchor ? long : 0),
										y: at[1] - px * 1.2,
										w: long * (anchor ? 2 : 1),
										h: px * 1.6
									},
									m
								)
							);
							further(c, own);
						} else if (isNode(c) && c.name === 'textPath') {
							const along = this.#file.target(c);
							const parts = along && this.#outline(along, l)?.parts;
							const b = parts?.length ? boxed(boundsOfParts(parts), m) : null;
							if (b) out.push(grown(b, size * growth(m) * 1.3));
						}
				};
				further(node, look);
				return out;
			}
		}
		const outline = this.#outline(node, look);
		// One with more points than can be read is as large as the page.
		if (!outline) return [this.page];
		if (!outline.parts.length) return [];
		const b = boundsOfParts(mapParts(outline.parts, (p) => through(m, p)));
		const hasLine = !/^\s*none\b/i.test(look.get('stroke') ?? 'none');
		const thick = hasLine ? this.#thickness(look) * growth(m) : 0;
		const hasEnds = ['marker-start', 'marker-mid', 'marker-end'].some((k) => urlIn(look.get(k)));
		return [grown(b, hasEnds ? thick * 6 + 4 * growth(m) : thick)];
	}
}

const tidy = (n: number) => Math.round(n * 100) / 100;
const grown = (b: Box, by: number): Box => ({
	x: b.x - by,
	y: b.y - by,
	w: b.w + by * 2,
	h: b.h + by * 2
});
/** A pixel around it, and never without a width. */
const roomy = (b: Box): Box => {
	const out = grown(b, 1);
	const [x, y] = [Math.max(-FARTHEST, out.x), Math.max(-FARTHEST, out.y)];
	return {
		x: tidy(x),
		y: tidy(y),
		w: tidy(Math.min(FARTHEST, out.w)),
		h: tidy(Math.min(FARTHEST, out.h))
	};
};
const inReach = (b: Box) =>
	Math.abs(b.x) <= FARTHEST && Math.abs(b.y) <= FARTHEST && b.w <= FARTHEST && b.h <= FARTHEST;
function overlap(a: Box, b: Box): Box | null {
	const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
	const [w, h] = [Math.min(a.x + a.w, b.x + b.w) - x, Math.min(a.y + a.h, b.y + b.h) - y];
	return w > 0 && h > 0 ? { x, y, w, h } : null;
}
/** The upright box around a box that is moved. */
const boxed = (b: Box, m: Matrix): Box =>
	boundsOfParts(mapParts([rounded(b, 0, 0)], (p) => through(m, p)));

/** How far a filter reaches past what it is on. */
function filtered(b: Box, filter: Node | undefined, m: Matrix): Box {
	if (!filter) return grown(b, 60);
	if (filter.attrs.get('filterUnits') === 'userSpaceOnUse') {
		const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => length(filter.attrs.get(k)));
		if (x !== null && y !== null && w && h) return boxed({ x, y, w, h }, m);
		return grown(b, Math.max(b.w, b.h) * 0.1);
	}
	const part = (k: string, usual: number) => {
		const v = length(filter.attrs.get(k), 1);
		return v === null ? usual : Math.min(10, Math.max(-10, v));
	};
	return {
		x: b.x + b.w * part('x', -0.1),
		y: b.y + b.h * part('y', -0.1),
		w: b.w * Math.max(0, part('width', 1.2)),
		h: b.h * Math.max(0, part('height', 1.2))
	};
}

/** A box, with its corners as round as asked for. */
function rounded({ x, y, w, h }: Box, rx: number, ry: number): PathPart {
	const [r, b] = [x + w, y + h];
	if (!rx || !ry)
		return {
			closed: true,
			nodes: (
				[
					[x, y],
					[r, y],
					[r, b],
					[x, b]
				] as Point[]
			).map((at) => ({ at }))
		};
	const part: PathPart = { closed: true, nodes: [] };
	const corners: [Point, Point][] = [
		[
			[x, y + ry],
			[x + rx, y]
		],
		[
			[r - rx, y],
			[r, y + ry]
		],
		[
			[r, b - ry],
			[r - rx, b]
		],
		[
			[x + rx, b],
			[x, b - ry]
		]
	];
	for (const [from, to] of corners) {
		const [[c1, c2]] = arc(from, rx, ry, 0, false, true, to);
		const last = part.nodes.at(-1);
		// Where a side has no length, two corners share a point.
		if (last && Math.hypot(last.at[0] - from[0], last.at[1] - from[1]) < 1e-9) last.after = c1;
		else part.nodes.push({ at: from, after: c1 });
		part.nodes.push({ at: to, before: c2 });
	}
	const [first, last] = [part.nodes[0], part.nodes.at(-1)!];
	if (Math.hypot(first.at[0] - last.at[0], first.at[1] - last.at[1]) < 1e-9) {
		first.before = last.before!;
		part.nodes.pop();
	}
	return part;
}

/** A box after a transform, turned rather than aslant. */
function put(b: Box, m: Matrix): { box: Box; style: ShapeStyle } | null {
	const kept = takenApart(m);
	if (!kept) return null;
	const [cx, cy] = through(m, [b.x + b.w / 2, b.y + b.h / 2]);
	const [w, h] = [b.w * kept.kx, b.h * kept.ky];
	return {
		box: { x: cx - w / 2, y: cy - h / 2, w, h },
		style: { ...(kept.turn && { turn: kept.turn }), ...(kept.flip && { flipY: true }) }
	};
}

function transformOf(node: Node, look: Style): Matrix {
	// Of a transform in a style, only one about the corner can be followed.
	return transformIn(look.get('transform') ?? node.attrs.get('transform'));
}

function titleOf(node: Node): string {
	const title = node.children.find((c): c is Node => isNode(c) && c.name === 'title');
	return title ? cleanName(textIn(title)) : '';
}
/** The name something was given, if a person gave it: not one that a program counted up. */
function nameOf(node: Node): string {
	const given = cleanName(node.attrs.get('inkscape:label') ?? '') || titleOf(node);
	if (given) return given;
	const id = cleanName(
		(node.attrs.get('id') ?? '').replace(/_x([0-9a-f]{2})_/gi, ' ').replace(/_+/g, ' ')
	);
	const isCounted = /^[a-z]*[\s.-]*\d[\da-f\s.-]*$/i.test(id) || /^[\da-f-]{8,}$/i.test(id);
	return isCounted || /\d{3,}|:/.test(id) ? '' : id;
}

/** What to say of a file that can't be opened. */
export const whyNot = (err: unknown) =>
	err instanceof SvgError ? err.message : 'This SVG could not be opened.';
