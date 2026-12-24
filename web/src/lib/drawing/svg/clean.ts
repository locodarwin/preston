// Writes elements of a file from elsewhere anew, for what the editor can't take apart: with
// only the elements, attributes and values listed here, names of its own for all IDs, and
// nothing that runs, links or loads. No part of the file is copied without having been read.
import { esc } from '../paint';
import { transformIn, type Matrix } from './matrix';
import { INHERITED, PROPERTIES, urlIn, type Style } from './css';
import { hrefOf, MAX_NESTED, SvgFile } from './file';
import { isNode, SvgError, type Node } from './xml';

const words = (s: string) => new Set(s.split(/\s+/));

/** What is drawn, and what that is painted and cut with. */
const ELEMENTS = words(`svg g a switch path rect circle ellipse line polyline polygon text tspan
	textPath use symbol image linearGradient radialGradient stop pattern clipPath mask marker filter
	feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting
	feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR
	feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting
	feSpotLight feTile feTurbulence`);
/** Drawn only where something names them. */
const BY_NAME = words(
	'symbol linearGradient radialGradient pattern clipPath mask marker filter defs style'
);
const ATTRIBUTES = words(`x y width height rx ry cx cy r fx fy fr x1 y1 x2 y2 d points pathLength
	transform viewBox preserveAspectRatio dx dy rotate textLength lengthAdjust startOffset method
	spacing side offset gradientUnits gradientTransform spreadMethod patternUnits
	patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits markerUnits
	markerWidth markerHeight orient refX refY filterUnits primitiveUnits in in2 result type values
	mode operator k1 k2 k3 k4 stdDeviation radius baseFrequency numOctaves seed stitchTiles scale
	xChannelSelector yChannelSelector surfaceScale diffuseConstant specularConstant
	specularExponent azimuth elevation z pointsAtX pointsAtY pointsAtZ limitingConeAngle order
	kernelMatrix kernelUnitLength divisor bias targetX targetY edgeMode preserveAlpha tableValues
	slope intercept amplitude exponent`);
/** Properties whose value may name a part of the file. */
const NAMES_PART = words('fill stroke clip-path mask filter marker-start marker-mid marker-end');
/** Numbers, words, colors and the brackets of transforms: nothing an address could be written with. */
const SAFE = /^[\w\s.,+\-%#()]*$/;

const MAX_COST = 50_000;
/** Letters of all that is written for one file. */
const MAX_WRITTEN = 30_000_000;
const MAX_FILTER_STEPS = 40;
const TOO_LARGE = 'This SVG is too large to open here.';

/** Where something is in a file, with all it needs to be drawn alone. */
export interface Source {
	node: Node;
	/** From where it is to the drawing. */
	matrix: Matrix;
	/** What it takes from around it. */
	around: Style;
}

/** Counts what is written for a file, over all its pieces. */
export class Budget {
	#left = MAX_WRITTEN;
	spend(n: number) {
		if ((this.#left -= n) < 0) throw new SvgError(TOO_LARGE);
	}
}

const RASTER: Record<string, (b: string) => boolean> = {
	png: (b) => b.startsWith('\x89PNG'),
	jpeg: (b) => b.startsWith('\xff\xd8\xff'),
	gif: (b) => b.startsWith('GIF8'),
	webp: (b) => b.startsWith('RIFF') && b.slice(8, 12) === 'WEBP'
};
export interface Data {
	type: string;
	base64: string;
	/** An SVG, as text, in place of `base64`. */
	svg?: string;
}
/**
 * A picture written into a file, as one: PNG, JPEG, GIF or WebP that begins as such, or an SVG,
 * itself written anew. Null for anything else.
 */
export function pictureIn(href: string | undefined, depth = 0): Data | null {
	const m = /^\s*data:image\/(png|jpe?g|gif|webp|svg\+xml)((?:;[\w=-]{1,40})*),/i.exec(
		(href ?? '').slice(0, 200)
	);
	if (!m) return null;
	const rest = href!.slice(m[0].length);
	const is64 = /;base64$/i.test(m[2]);
	const kind = m[1].toLowerCase().replace('jpg', 'jpeg');
	if (kind === 'svg+xml') {
		if (depth > 0) return null;
		try {
			const text = is64 ? utf8From(atob(rest.replace(/\s+/g, ''))) : decodeURIComponent(rest);
			return { type: 'image/svg+xml', base64: toBase64(cleanSvg(text, depth + 1)) };
		} catch {
			return null;
		}
	}
	const base64 = rest.replace(/\s+/g, '');
	if (!is64 || !/^[a-z0-9+/]+={0,2}$/i.test(base64)) return null;
	try {
		return RASTER[kind](atob(base64.slice(0, 64))) ? { type: `image/${kind}`, base64 } : null;
	} catch {
		return null;
	}
}
const utf8From = (bytes: string) =>
	new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
export function toBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let out = '';
	for (let i = 0; i < bytes.length; i += 0x8000)
		out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(out);
}

/** Writes elements, and what they name, once each. */
export class Cleaner {
	readonly #file: SvgFile;
	readonly #budget: Budget;
	readonly #depth: number;
	/** What is named, by the ID it had. `busy` while it is written: what names itself is cut there. */
	readonly #named = new Map<string, { id: string; cost: number; svg: string } | 'busy' | null>();
	#nested = 0;

	constructor(file: SvgFile, budget = new Budget(), depth = 0) {
		this.#file = file;
		this.#budget = budget;
		this.#depth = depth;
	}

	/** An SVG file of some elements, showing a box of the drawing. */
	piece(sources: Source[], [x, y, w, h]: number[]): string {
		let cost = 0;
		const body = sources
			.map(({ node, matrix, around }) => {
				const [svg, n] = this.#write(node);
				cost += n;
				let attrs = matrix.every((v, i) => v === [1, 0, 0, 1, 0, 0][i])
					? ''
					: ` transform="matrix(${matrix.map(short).join(' ')})"`;
				for (const k of INHERITED) {
					const v = around.get(k);
					if (v === undefined) continue;
					const [attr, more] = this.#property(k, v);
					attrs += attr;
					cost += more;
				}
				return attrs ? `<g${attrs}>${svg}</g>` : svg;
			})
			.join('');
		this.#spend(cost, 0);
		return this.#whole(body, [x, y, w, h], `width="${short(w)}" height="${short(h)}"`);
	}

	/** The whole file. */
	all(): string {
		const { root } = this.#file;
		const [body] = this.#inside(root);
		let attrs = '';
		for (const k of ['width', 'height', 'preserveAspectRatio']) {
			const v = root.attrs.get(k);
			if (v && SAFE.test(v)) attrs += ` ${k}="${v}"`;
		}
		for (const [k, v] of this.#file.own(root)) attrs += this.#property(k, v)[0];
		const box = (root.attrs.get('viewBox') ?? '').split(/[\s,]+/).map(Number);
		return this.#whole(body, box.length === 4 && box.every(Number.isFinite) ? box : null, attrs);
	}

	#whole(body: string, box: number[] | null, attrs: string): string {
		const defs = [...this.#named.values()].map((n) => (n && n !== 'busy' ? n.svg : '')).join('');
		return (
			`<svg xmlns="http://www.w3.org/2000/svg"${box ? ` viewBox="${box.map(short).join(' ')}"` : ''} ${attrs.trim()}>` +
			(defs && `<defs>${defs}</defs>`) +
			body +
			'</svg>'
		);
	}

	#spend(cost: number, letters: number) {
		if (cost > MAX_COST) throw new SvgError(TOO_LARGE);
		this.#budget.spend(letters);
	}

	/** What is in an element, and what it costs to draw. */
	#inside(node: Node): [string, number] {
		const isText = node.name === 'text' || node.name === 'tspan' || node.name === 'textPath';
		let out = '';
		let cost = 0;
		let steps = 0;
		for (const child of node.children) {
			if (!isNode(child)) {
				if (isText) out += esc(child);
				continue;
			}
			if (BY_NAME.has(child.name)) continue;
			if (node.name === 'filter' && ++steps > MAX_FILTER_STEPS) break;
			const [svg, n] = this.#write(child);
			out += svg;
			cost += n;
			// Of a switch, the first that can be drawn.
			if (node.name === 'switch' && svg) break;
		}
		this.#spend(cost, isText ? out.length : 0);
		return [out, cost];
	}

	#write(node: Node, id?: string): [string, number] {
		if (!ELEMENTS.has(node.name)) return ['', 0];
		if (this.#nested >= MAX_NESTED) return ['', 0];
		this.#nested++;
		try {
			let cost = 1;
			let attrs = id ? ` id="${id}"` : '';
			const moved = this.#file.own(node).get('transform');
			for (const [k, v] of node.attrs)
				if (ATTRIBUTES.has(k) && !(moved && k === 'transform')) attrs += attribute(k, v);
			if (moved) attrs += ` transform="matrix(${transformIn(moved).map(short).join(' ')})"`;
			for (const [k, v] of this.#file.own(node)) {
				const [attr, n] = this.#property(k, v);
				attrs += attr;
				cost += n;
			}
			const href = hrefOf(node);
			if (node.name === 'image') {
				const data = pictureIn(href, this.#depth);
				if (!data) return ['', 0];
				attrs += ` href="data:${data.type};base64,${data.base64}"`;
			} else if (href && node.name !== 'a') {
				const target = href.trim()[0] === '#' ? this.#name(href.trim().slice(1)) : null;
				if (target) {
					attrs += ` href="#${target.id}"`;
					cost += target.cost;
				} else if (node.name === 'use' || node.name === 'textPath') return ['', 0];
			}
			const [inside, more] = this.#inside(node);
			cost += more;
			this.#spend(cost, attrs.length + 20);
			// A link is only what is in it.
			const name = node.name === 'a' ? 'g' : node.name;
			return [inside ? `<${name}${attrs}>${inside}</${name}>` : `<${name}${attrs}/>`, cost];
		} finally {
			this.#nested--;
		}
	}

	/** A property as an attribute, and what it costs. Nothing for one that is not understood. */
	#property(k: string, v: string): [string, number] {
		if (!PROPERTIES.has(k) || k === 'transform' || v === 'inherit') return ['', 0];
		if (k === 'font-family') {
			const fonts = v.replace(/[^\p{L}\p{N}\s,_-]/gu, '').trim();
			return [fonts && ` font-family="${fonts}"`, 0];
		}
		if (/url|\\|image/i.test(v)) {
			const id = NAMES_PART.has(k) ? urlIn(v) : null;
			const target = id ? this.#name(id) : null;
			if (target) return [` ${k}="url(#${target.id})"`, target.cost];
			const instead = v.slice(v.indexOf(')') + 1).trim();
			return [k === 'fill' || k === 'stroke' ? attribute(k, instead || 'none') : '', 0];
		}
		return [attribute(k, v), 0];
	}

	/** Has something the file names written among the definitions, and gives its new name. */
	#name(old: string): { id: string; cost: number } | null {
		const known = this.#named.get(old);
		if (known !== undefined) return known === 'busy' ? null : known;
		const node = this.#file.ids.get(old);
		if (!node) return null;
		this.#named.set(old, 'busy');
		const id = `p${this.#named.size}`;
		const [svg, cost] = this.#write(node, id);
		const made = svg ? { id, cost, svg } : null;
		this.#named.set(old, made);
		return made;
	}
}

const short = (n: number) => String(Math.round(n * 1000) / 1000 + 0);

function attribute(k: string, v: string): string {
	if (!SAFE.test(v) || /url/i.test(v)) return '';
	// A pattern of noise takes as long as it has layers.
	if (k === 'numOctaves') return ` ${k}="${Math.min(8, Math.max(0, Number.parseInt(v, 10) || 0))}"`;
	return ` ${k}="${v.trim()}"`;
}

/** A whole SVG file from anywhere, written anew. Throws what is wrong with one that can't be. */
export const cleanSvg = (text: string, depth = 0): string =>
	new Cleaner(new SvgFile(text), new Budget(), depth).all();
