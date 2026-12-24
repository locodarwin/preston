// A file as it was read: what its elements look like once its styles are worked out, what has
// an ID, and what in it will not be kept.
import type { Font } from '../model';
import { BLACK, colorIn, fainter } from './color';
import { INHERITED, Sheet, urlIn, type Style } from './css';
import { number } from './matrix';
import { isNode, readXml, SvgError, textIn, type Node } from './xml';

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

/** Elements visited, counting each use of a part again. */
const MAX_VISITS = 50_000;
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
	readonly #sheet = new Sheet();
	readonly #own = new Map<Node, Style>();
	#visits = 0;

	constructor(text: string) {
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

	/** Counts something that is drawn. A part used again counts again, so that uses of uses end. */
	visit() {
		if (++this.#visits > MAX_VISITS) throw new SvgError('This SVG is too large to open here.');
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
		const href = hrefOf(node)?.trim();
		return href?.[0] === '#' ? this.ids.get(href.slice(1)) : undefined;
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
	#flat(node: Node): string | null {
		if (node.name === 'pattern') return null;
		let from: Node | undefined = node;
		for (let i = 0; from && i < 10; i++) {
			const stops = from.children.filter((c): c is Node => isNode(c) && c.name === 'stop');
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
			from = this.target(from);
		}
		return null;
	}
}

export const hrefOf = (node: Node) => node.attrs.get('href') ?? node.attrs.get('xlink:href');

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
