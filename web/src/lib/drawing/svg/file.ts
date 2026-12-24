// A file as it was read: what its elements look like once its styles are worked out, what has
// an ID, and what in it will not be kept.
import type { Font } from '../model';
import { lengthOf, type PathPart } from '../path';
import { Budget, ELEMENT } from './budget';
import { pictureIn, type Data } from './clean';
import { BLACK, colorIn, fainter } from './color';
import { INHERITED, MAX_VALUE, Sheet, urlIn, type Style } from './css';
import { number, numbers } from './matrix';
import { pathIn } from './pathdata';
import { isNode, readXml, textIn, type Node } from './xml';

/** What was taken out of a file, by kind. */
export interface Removed {
	/** Programs: scripts, and what runs when something is clicked or loads. */
	scripts: number;
	links: number;
	/** What it would have loaded from elsewhere: pictures, fonts, styles, parts of other files. */
	outside: number;
	/** Pieces of web pages. */
	html: number;
	/** Things that move. */
	motion: number;
}

/** Steps of an outline that are read. One with more of them is not taken apart. */
const MAX_STEPS = 20_000;
/** How deep parts go in parts, by use. */
export const MAX_NESTED = 150;

const MOTION = new Set(['animate', 'animateTransform', 'animateMotion', 'animateColor', 'set']);
/** Units of length, in pixels. */
const UNITS: Record<string, number> = {
	'': 1,
	px: 1,
	pt: 4 / 3,
	pc: 16,
	in: 96,
	cm: 96 / 2.54,
	mm: 96 / 25.4,
	q: 96 / 101.6
};

export interface Paint {
	/** A color, or null for none. */
	color: string | null;
	/** A gradient or pattern, by its ID. */
	from?: string;
}

export class SvgFile {
	readonly root: Node;
	readonly removed: Removed = { scripts: 0, links: 0, outside: 0, html: 0, motion: 0 };
	readonly ids = new Map<string, Node>();
	readonly #parents = new Map<Node, Node>();
	readonly budget: Budget;
	readonly #sheet: Sheet;
	readonly #own = new Map<Node, Style>();
	// What is worked out once for a node, however often it is used.
	readonly #flats = new Map<Node, string | null>();
	readonly #weights = new Map<Node, number>();
	readonly #lines = new Map<Node, PathPart[] | null>();
	readonly #pictures = new Map<Node, Data | null>();
	readonly #views = new Map<Node, readonly number[]>();
	#dashes: { longest: number; all: number; finest: number } | undefined;

	constructor(text: string, budget = new Budget()) {
		this.budget = budget;
		this.#sheet = new Sheet(budget);
		const { root, loads } = readXml(text);
		this.root = root;
		this.#look(root);
		this.removed.outside += loads + this.#sheet.loads;
	}

	/** Goes over all of it once, for IDs, styles and what is taken out. */
	#look(node: Node) {
		const { removed } = this;
		if (node.name[0] === '?') {
			if (/^\?(script|iframe|object|embed)$/i.test(node.name)) removed.scripts++;
			return;
		}
		if (node.name === 'script') removed.scripts++;
		else if (node.name === 'foreignObject') {
			// Whatever is in it goes with it.
			removed.html++;
			return;
		}
		if (MOTION.has(node.name)) removed.motion++;
		else if (node.name === 'style') this.#sheet.add(textIn(node));
		const id = node.attrs.get('id');
		if (id && !this.ids.has(id)) this.ids.set(id, node);
		for (const [name, value] of node.attrs) {
			if (/^on/i.test(name)) removed.scripts++;
			else if (name === 'style' || name === 'fill' || name === 'filter' || name === 'mask') {
				if (/url\s*\(/i.test(value) && urlIn(value.slice(value.search(/url\s*\(/i))) === null)
					removed.outside++;
			}
		}
		const href = hrefOf(node);
		if (href && href[0] !== '#' && node.name !== 'script') {
			if (/^[\s\p{Cc}]*(java|vb)script[\s\p{Cc}]*:/iu.test(href)) removed.scripts++;
			else if (node.name === 'a') removed.links++;
			else if (!/^data:image\//i.test(href)) removed.outside++;
		}
		for (const child of node.children)
			if (isNode(child)) {
				this.#parents.set(child, node);
				this.#look(child);
			}
	}

	/**
	 * Counts something that is looked at, before it is. A part used again counts again, with all
	 * that is written in it, so that uses of uses end.
	 */
	visit(node: Node) {
		let weight = this.#weights.get(node);
		if (weight === undefined) {
			let letters = 0;
			// Those of an outline and of a picture are read once.
			for (const [k, v] of node.attrs) if (!READ_ONCE.has(k)) letters += v.length;
			if (node.name === 'text' || node.name === 'tspan') letters += textIn(node).length;
			weight = ELEMENT + node.children.length + Math.ceil(letters / 20);
			this.#weights.set(node, weight);
		}
		this.budget.work(weight);
	}

	/** The outline of a path or of lines, in its own pixels. Null for one with too much in it. */
	line(node: Node): PathPart[] | null {
		let parts = this.#lines.get(node);
		if (parts !== undefined) return parts;
		if (node.name === 'path') parts = pathIn(node.attrs.get('d') ?? '', MAX_STEPS);
		else {
			const all = numbers(node.attrs.get('points'), MAX_STEPS);
			const nodes: PathPart['nodes'] = [];
			for (let i = 0; i + 1 < all.length; i += 2) nodes.push({ at: [all[i], all[i + 1]] });
			parts = nodes.length > 1 ? [{ closed: node.name === 'polygon', nodes }] : [];
		}
		this.#lines.set(node, parts);
		return parts;
	}

	/** The picture written into an `image`, read once. */
	picture(node: Node, depth = 0): Data | null {
		let data = this.#pictures.get(node);
		if (data === undefined)
			this.#pictures.set(node, (data = pictureIn(hrefOf(node), depth, this.budget)));
		return data;
	}

	/** The box an element shows of what is in it: four numbers, or none. */
	view(node: Node): readonly number[] {
		let view = this.#views.get(node);
		if (!view) {
			const said = numbers(node.attrs.get('viewBox')?.slice(0, MAX_VALUE), 4);
			this.#views.set(node, (view = said.length === 4 ? said : []));
		}
		return view;
	}

	/** How long an element's outline is, about, in its own pixels. */
	reach(node: Node): number {
		const n = (k: string) => Math.abs(length(node.attrs.get(k), this.view(this.root)[2] ?? 0) ?? 0);
		switch (node.name) {
			case 'path':
			case 'polyline':
			case 'polygon': {
				const parts = this.line(node);
				return parts ? lengthOf(parts) : Infinity;
			}
			case 'rect':
				return 2 * (n('width') + n('height'));
			case 'circle':
				return 7 * n('r');
			case 'ellipse':
				return 7 * Math.max(n('rx'), n('ry'));
			case 'line':
				return n('x1') + n('x2') + n('y1') + n('y2');
			case 'text':
				return 40 * textIn(node).length;
		}
		return 0;
	}

	/**
	 * The dashes there are to draw: how long the longest outline is and all of them are, and the
	 * room that one dash of the finest has. A dash and what it is on are stretched alike.
	 */
	get dashes(): { longest: number; all: number; finest: number } {
		if (this.#dashes) return this.#dashes;
		let [longest, all, finest] = [0, 0, Infinity];
		const see = (node: Node) => {
			const reach = this.reach(node);
			longest = Math.max(longest, reach);
			if (reach < Infinity) all += reach;
			const step = dashStep(this.own(node).get('stroke-dasharray'));
			if (step) finest = Math.min(finest, step);
			for (const c of node.children) if (isNode(c) && c.name[0] !== '?') see(c);
		};
		see(this.root);
		return (this.#dashes = { longest, all, finest });
	}

	/** What is said of an element itself. */
	own(node: Node): Style {
		let style = this.#own.get(node);
		if (!style) {
			const around: Node[] = [];
			for (let at = this.#parents.get(node); at; at = this.#parents.get(at)) around.unshift(at);
			this.#own.set(node, (style = this.#sheet.of(node, around)));
		}
		return style;
	}

	/** How an element looks where it is: what is said of it, and what it takes from around it. */
	look(node: Node, around: Style): Map<string, string> {
		const own = this.own(node);
		const out = new Map(own);
		for (const k of INHERITED) {
			const mine = own.get(k);
			if (mine !== undefined && mine !== 'inherit') continue;
			const theirs = around.get(k);
			if (theirs === undefined) out.delete(k);
			else out.set(k, theirs);
		}
		const outer = Number(around.get('font-size') ?? 16);
		const size = own.get('font-size');
		if (size && size !== 'inherit') out.set('font-size', String(fontSize(size, outer)));
		return out;
	}

	/** What `use` and the like name, if it is in the file. */
	target(node: Node): Node | undefined {
		const id = idIn(node);
		return id === null ? undefined : this.ids.get(id);
	}

	/** The color something is filled or drawn in. */
	paint(look: Style, which: 'fill' | 'stroke'): Paint {
		let v = look.get(which) ?? (which === 'fill' ? BLACK : 'none');
		const id = urlIn(v);
		if (id !== undefined) {
			const target = id === null ? undefined : this.ids.get(id);
			const flat = target && this.#flat(target);
			if (flat) v = flat;
			else if (target && /^(linearGradient|radialGradient|pattern)$/.test(target.name))
				return { color: null, from: id! };
			// Without one, what is written after it counts.
			else v = v.slice(v.indexOf(')') + 1).trim() || 'none';
		}
		if (/^currentcolor$/i.test(v)) v = look.get('color') ?? BLACK;
		if (v === 'none' || /^context-/.test(v)) return { color: null };
		const color = colorIn(v) ?? (which === 'fill' ? BLACK : null);
		const opacity = share(look.get(`${which}-opacity`));
		if (!color || opacity <= 0 || (color.length > 7 && color.endsWith('00')))
			return { color: null };
		return { color: fainter(color, opacity) };
	}

	/** The one color of a gradient that has no other. */
	#flat(node: Node, deep = 0): string | null {
		if (node.name === 'pattern') return null;
		const known = this.#flats.get(node);
		if (known !== undefined) return known;
		// Until it is known: one that names itself has none.
		this.#flats.set(node, null);
		const color = this.#flatOf(node, deep);
		this.#flats.set(node, color);
		return color;
	}
	#flatOf(node: Node, deep: number): string | null {
		const stops = node.children.filter((c): c is Node => isNode(c) && c.name === 'stop');
		if (stops.length) {
			const colors = new Set(
				stops.map((s) => {
					const own = this.own(s);
					const color = colorIn(own.get('stop-color') ?? BLACK) ?? BLACK;
					return fainter(color, share(own.get('stop-opacity')));
				})
			);
			return colors.size === 1 ? [...colors][0] : null;
		}
		const from = this.target(node);
		this.budget.work(1);
		return from && deep < 10 ? this.#flat(from, deep + 1) : null;
	}
}

export const hrefOf = (node: Node) => node.attrs.get('href') ?? node.attrs.get('xlink:href');
/** The ID a `use` and the like name, or null. */
export function idIn(node: Node): string | null {
	const href = hrefOf(node);
	if (!href || href.length > MAX_VALUE) return null;
	const id = href.trim();
	return id[0] === '#' ? id.slice(1) : null;
}

const READ_ONCE = new Set(['d', 'points', 'href', 'xlink:href', 'style', 'class']);

/** The room one dash or gap has of those a line is written with, or null for a line without. */
export function dashStep(v: string | undefined): number | null {
	if (!v) return null;
	const list = numbers(v, 100);
	const sum = list.reduce((n, x) => n + Math.max(0, x), 0);
	return sum > 0 ? sum / list.length : null;
}

/** A share from 0 to 1, whole when it says nothing. */
export function share(v: string | undefined): number {
	if (!v) return 1;
	const n = Number.parseFloat(v) / (v.trim().endsWith('%') ? 100 : 1);
	return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}

/** A length in pixels. `whole` is what a percentage is of. */
export function length(v: string | undefined, whole = 0, font = 16): number | null {
	const said = v?.trim() ?? '';
	// None is longer, and the search goes back and forth over what doesn't fit.
	if (said.length > 60) return null;
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*|%)$/i.exec(said);
	const n = number(m?.[1]);
	if (!m || n === null) return null;
	const unit = m[2].toLowerCase();
	if (unit === '%') return (n / 100) * whole;
	if (unit === 'em' || unit === 'rem') return n * font;
	if (unit === 'ex' || unit === 'ch') return (n * font) / 2;
	return Object.hasOwn(UNITS, unit) ? n * UNITS[unit] : null;
}

const SIZES: Record<string, number> = {
	'xx-small': 9,
	'x-small': 10,
	small: 13,
	medium: 16,
	large: 18,
	'x-large': 24,
	'xx-large': 32
};
function fontSize(v: string, outer: number): number {
	const word = v.trim().toLowerCase();
	if (Object.hasOwn(SIZES, word)) return SIZES[word];
	if (word === 'smaller') return outer / 1.2;
	if (word === 'larger') return outer * 1.2;
	return Math.min(10_000, Math.max(0, length(word, outer, outer) ?? outer));
}

/** Which of the editor's fonts is nearest to one that is named. */
export function fontOf(family: string | undefined): Font {
	const f = (family ?? '').toLowerCase();
	if (/mono|courier|consol|menlo|code/.test(f)) return 'mono';
	if (!/sans/.test(f) && /serif|times|georgia|garamond|palatino|cambria|minion|roman/.test(f))
		return 'serif';
	return 'sans';
}
export const isBold = (look: Style) => {
	const w = look.get('font-weight') ?? '';
	return w === 'bold' || w === 'bolder' || Number.parseInt(w, 10) >= 600;
};
