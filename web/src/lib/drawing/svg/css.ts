// The styles in a file: which rules are for an element, and what they and its attributes say.
// Only properties that are known are read, and nothing in them can load anything.
import { TOO_LARGE, type Budget } from './budget';
import { SvgError, type Node } from './xml';

/** What an element takes from the one it is in. */
export const INHERITED = [
	'fill',
	'fill-opacity',
	'fill-rule',
	'stroke',
	'stroke-width',
	'stroke-opacity',
	'stroke-linecap',
	'stroke-linejoin',
	'stroke-miterlimit',
	'stroke-dasharray',
	'stroke-dashoffset',
	'color',
	'font-family',
	'font-size',
	'font-weight',
	'font-style',
	'text-anchor',
	'letter-spacing',
	'word-spacing',
	'visibility',
	'marker-start',
	'marker-mid',
	'marker-end',
	'paint-order',
	'clip-rule',
	'dominant-baseline',
	'writing-mode',
	'color-interpolation-filters',
	'white-space'
] as const;
const OWN = [
	'opacity',
	'display',
	'clip-path',
	'mask',
	'filter',
	'mix-blend-mode',
	'isolation',
	'overflow',
	'vector-effect',
	'text-decoration',
	'baseline-shift',
	'alignment-baseline',
	'stop-color',
	'stop-opacity',
	'flood-color',
	'flood-opacity',
	'lighting-color',
	'transform'
] as const;
export const PROPERTIES: ReadonlySet<string> = new Set([...INHERITED, ...OWN]);
export type Style = ReadonlyMap<string, string>;

const MAX_RULES = 3000;
/** Letters a value may have, also one in an attribute. */
export const MAX_VALUE = 2000;

interface Simple {
	tag: string;
	id: string;
	classes: string[];
}
interface Rule {
	/** The last is for the element itself, those before it for what it is in. */
	way: Simple[];
	weight: number;
	said: Map<string, { value: string; important: boolean }>;
}

export class Sheet {
	readonly #rules: Rule[] = [];
	readonly #budget: Budget;
	readonly #classes = new WeakMap<Node, ReadonlySet<string>>();
	/** Things the styles would load: other styles, fonts, pictures. */
	loads = 0;

	constructor(budget: Budget) {
		this.#budget = budget;
	}

	add(css: string) {
		const text = css.replace(/\/\*[^]*?(?:\*\/|$)/g, ' ').replace(/<!--|-->/g, ' ');
		// One thing after another, never two that can both take white space: a search that goes
		// back and forth over a million spaces takes minutes.
		for (const [, address] of text.matchAll(/@import[^;]*|url\(([^;})]*)/gi))
			if (address === undefined || !/^["']?#/.test(address.trim())) this.loads++;
		let at = 0;
		// Each is looked for again only once it is passed, so that all of it is gone through once.
		const next = (c: string) => {
			let found = -2;
			return () => {
				if (found !== -1 && found < at) found = text.indexOf(c, at);
				return found;
			};
		};
		const [nextOpen, nextSemi] = [next('{'), next(';')];
		while (at < text.length) {
			const [open, semi] = [nextOpen(), nextSemi()];
			// A statement without a block, as @import and @charset are.
			if (semi >= 0 && (open < 0 || semi < open)) {
				at = semi + 1;
				continue;
			}
			if (open < 0) break;
			const head = text.slice(at, open).trim();
			const close = blockEnd(text, open);
			if (head[0] !== '@') this.#rule(head, text.slice(open + 1, close));
			at = close + 1;
		}
	}

	#rule(head: string, body: string) {
		if (head.length > 5000) return;
		const said = declared(body);
		if (!said.size) return;
		for (const one of head.split(',')) {
			const way = selector(one);
			if (!way) continue;
			if (this.#rules.length >= MAX_RULES) throw new SvgError(TOO_LARGE);
			const weight = way.reduce(
				(n, s) => n + (s.id ? 10_000 : 0) + s.classes.length * 100 + (s.tag ? 1 : 0),
				0
			);
			this.#rules.push({ way, weight, said });
		}
	}

	/** What the rules, its attributes and its own style say of an element. `around` is what it is in, outermost first. */
	of(node: Node, around: readonly Node[]): Map<string, string> {
		const out = new Map<string, string>();
		for (const [k, v] of node.attrs)
			if (PROPERTIES.has(k) && k !== 'transform' && v.length <= MAX_VALUE) out.set(k, v.trim());
		const own = declared(node.attrs.get('style') ?? '');
		const strong: Map<string, string>[] = [];
		const mine: Rule[] = [];
		for (const rule of this.#rules) {
			if (!this.#fits(rule.way.at(-1)!, node) || !this.#isIn(rule.way, around)) continue;
			this.#budget.tries(rule.said.size);
			mine.push(rule);
		}
		// Of two as strong, the later one counts: sort() keeps their order.
		mine.sort((a, b) => a.weight - b.weight);
		for (const said of [...mine.map((r) => r.said), own])
			for (const [k, { value, important }] of said) {
				if (important) strong.push(new Map([[k, value]]));
				else out.set(k, value);
			}
		for (const m of strong) for (const [k, v] of m) out.set(k, v);
		return out;
	}

	#isIn(way: Simple[], around: readonly Node[]): boolean {
		let i = around.length - 1;
		for (let j = way.length - 2; j >= 0; j--) {
			while (i >= 0 && !this.#fits(way[j], around[i])) i--;
			if (i-- < 0) return false;
		}
		return true;
	}

	#fits(s: Simple, node: Node): boolean {
		this.#budget.tries(1 + s.classes.length);
		if (s.tag && s.tag !== node.name) return false;
		if (s.id && s.id !== node.attrs.get('id')) return false;
		if (!s.classes.length) return true;
		let classes = this.#classes.get(node);
		if (!classes) {
			const said = node.attrs.get('class') ?? '';
			classes = new Set(said.length > MAX_VALUE ? [] : said.split(/\s+/));
			this.#classes.set(node, classes);
		}
		return s.classes.every((c) => classes.has(c));
	}
}

/** Where a block ends, with the blocks in it. */
function blockEnd(text: string, open: number): number {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === '{') depth++;
		else if (text[i] === '}' && --depth === 0) return i;
	}
	return text.length;
}

function selector(text: string): Simple[] | null {
	const words = text
		.trim()
		.split(/[\s>]+/)
		.filter(Boolean);
	if (!words.length || words.length > 8) return null;
	const way: Simple[] = [];
	for (const w of words) {
		// One with a pseudo-class, an attribute or a neighbor is not read.
		if (w.length > 200 || !/^(?:[a-z][\w-]*|\*)?(?:[.#][\w-]+)*$/i.test(w)) return null;
		way.push({
			tag: /^[a-z][\w-]*/i.exec(w)?.[0] ?? '',
			id: /#([\w-]+)/.exec(w)?.[1] ?? '',
			classes: [...w.matchAll(/\.([\w-]+)/g)].map((m) => m[1])
		});
	}
	return way;
}

/** The declarations in a style, of the properties that are known. */
function declared(css: string): Rule['said'] {
	const said: Rule['said'] = new Map();
	if (!css) return said;
	for (const one of css.replace(/\/\*[^]*?(?:\*\/|$)/g, ' ').split(';')) {
		const colon = one.indexOf(':');
		if (colon < 0) continue;
		const name = one.slice(0, colon).trim().toLowerCase();
		let value = one.slice(colon + 1).trim();
		if (!PROPERTIES.has(name) && name !== 'marker') continue;
		const important = /\s*!\s*important$/i.exec(value.slice(-40));
		if (important) value = value.slice(0, -important[0].length);
		if (!value || value.length > MAX_VALUE) continue;
		const all = name === 'marker' ? ['marker-start', 'marker-mid', 'marker-end'] : [name];
		for (const k of all) said.set(k, { value, important: !!important });
	}
	return said;
}

/** The ID in `url(#id)`, null for a url of anything else, undefined for no url at all. */
export function urlIn(v: string | undefined): string | null | undefined {
	if (!v || !/^\s*url\s*\(/i.test(v)) return undefined;
	return /^\s*url\(\s*(["']?)#([^"'()\\\s]{1,200})\1\s*\)/i.exec(v)?.[2] ?? null;
}
