// Reads the text of an SVG file into plain objects. It is a reader of our own so that nothing
// in a file from elsewhere is ever handed to the browser: no scripts, no entities, nothing
// that loads. It goes through the text once and stops at what is too large, before that takes
// memory or time.

/** Something about a file that keeps it from being opened, in words for a person. */
export class SvgError extends Error {}

export const MAX_LETTERS = 10_000_000;
export const MAX_ELEMENTS = 50_000;
export const MAX_DEPTH = 100;
const MAX_ATTRIBUTES = 200;
/** Prefixes that are known in one place. Each element with one of its own has a list of them all. */
const MAX_PREFIXES = 100;

const TOO_LARGE = 'This SVG is too large to open here.';
const BROKEN = 'This file is not an SVG, or it is damaged.';

export const SVG_NS = 'http://www.w3.org/2000/svg';
/** The namespaces that are read, and what their names go by here. */
const SPACES: Record<string, string> = {
	[SVG_NS]: '',
	'http://www.w3.org/1999/xlink': 'xlink:',
	'http://www.w3.org/XML/1998/namespace': 'xml:',
	'http://www.inkscape.org/namespaces/inkscape': 'inkscape:'
};
/** For files whose addresses are entities, which are not read: what the names usually stand for. */
const USUAL: Record<string, string> = {
	'': '',
	svg: '',
	xlink: 'xlink:',
	inkscape: 'inkscape:'
};
const OTHER = '?';

export interface Node {
	/** Its name in SVG; what is from elsewhere begins with '?'. */
	name: string;
	attrs: Map<string, string>;
	/** Elements and, between them, text. */
	children: (Node | string)[];
}
export const isNode = (n: Node | string): n is Node => typeof n !== 'string';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** What XML has no way to write: a file with one in it is no picture to any browser. */
// eslint-disable-next-line no-control-regex
const UNWRITABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

/** Text with the five entities of XML, and characters by number. What a file defines itself is left out. */
function plain(text: string): string {
	const said = text.includes('&') ? decoded(text) : text;
	return said.replace(UNWRITABLE, ' ');
}
function decoded(text: string): string {
	return text.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[\w.-]{1,40});/gi, (_, name: string) => {
		if (name[0] !== '#') return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : '';
		const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
		const isThere = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
		return isThere ? String.fromCodePoint(code) : '';
	});
}

const isSpace = (c: number) => c === 32 || c === 10 || c === 9 || c === 13;
/** What ends a name: white space, = / > < and quotes. */
const endsName = (c: number) =>
	isSpace(c) || c === 61 || c === 47 || c === 62 || c === 60 || c === 34 || c === 39;

interface Read {
	root: Node;
	/** Styles and the like that the file asks to load before its first element. */
	loads: number;
}

export function readXml(text: string): Read {
	if (text.length > MAX_LETTERS) throw new SvgError(TOO_LARGE);
	let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	let elements = 0;
	let loads = 0;
	let root: Node | null = null;
	/** The elements that are open, each with its name as written and the prefixes known in it. */
	const open: { node: Node; tag: string; spaces: ReadonlyMap<string, string> }[] = [];
	const none: ReadonlyMap<string, string> = new Map([['xml', 'xml:']]);

	const past = (end: string, from: number) => {
		const i = text.indexOf(end, from);
		if (i < 0) throw new SvgError(BROKEN);
		return i + end.length;
	};
	const name = () => {
		const from = at;
		while (at < text.length && !endsName(text.charCodeAt(at))) at++;
		if (at === from || at - from > 200) throw new SvgError(BROKEN);
		return text.slice(from, at);
	};
	const spaces = () => {
		while (at < text.length && isSpace(text.charCodeAt(at))) at++;
	};
	const say = (words: string) => {
		const children = open.at(-1)?.node.children;
		if (!children || !words) return;
		if (typeof children.at(-1) === 'string') children[children.length - 1] += words;
		else children.push(words);
	};

	while (at < text.length) {
		const lt = text.indexOf('<', at);
		if (lt < 0) break;
		if (lt > at && open.length) say(plain(text.slice(at, lt)));
		at = lt;
		if (text.startsWith('<!--', at)) {
			at = past('-->', at + 4);
		} else if (text.startsWith('<![CDATA[', at)) {
			const end = past(']]>', at + 9);
			say(text.slice(at + 9, end - 3).replace(UNWRITABLE, ' '));
			at = end;
		} else if (text.startsWith('<?', at)) {
			if (/^<\?xml-stylesheet\b/i.test(text.slice(at, at + 20))) loads++;
			at = past('?>', at + 2);
		} else if (text.startsWith('<!', at)) {
			// A document type. What it defines is not read.
			if (root) throw new SvgError(BROKEN);
			at = pastDoctype(text, at + 2);
		} else if (text.startsWith('</', at)) {
			at += 2;
			const tag = name();
			at = past('>', at);
			if (open.pop()?.tag !== tag) throw new SvgError(BROKEN);
			if (!open.length) break;
		} else {
			at++;
			const tag = name();
			if (++elements > MAX_ELEMENTS || open.length >= MAX_DEPTH) throw new SvgError(TOO_LARGE);
			const raw: [string, string][] = [];
			let isClosed = false;
			for (;;) {
				spaces();
				const c = text[at];
				if (c === undefined) throw new SvgError(BROKEN);
				if (c === '>') {
					at++;
					break;
				}
				if (c === '/') {
					if (text[at + 1] !== '>') throw new SvgError(BROKEN);
					at += 2;
					isClosed = true;
					break;
				}
				const key = name();
				spaces();
				if (text[at] !== '=') throw new SvgError(BROKEN);
				at++;
				spaces();
				const quote = text[at];
				if (quote !== '"' && quote !== "'") throw new SvgError(BROKEN);
				const end = past(quote, at + 1);
				if (raw.length >= MAX_ATTRIBUTES) throw new SvgError(TOO_LARGE);
				raw.push([key, text.slice(at + 1, end - 1)]);
				at = end;
			}
			const known = spacesOf(raw, open.at(-1)?.spaces ?? none);
			const node: Node = { name: named(tag, known, true), attrs: new Map(), children: [] };
			for (const [key, value] of raw) {
				if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
				node.attrs.set(named(key, known, false), plain(value));
			}
			const parent = open.at(-1);
			if (parent) parent.node.children.push(node);
			else if (root) throw new SvgError(BROKEN);
			else root = node;
			if (!isClosed) open.push({ node, tag, spaces: known });
			else if (!parent) break;
		}
	}
	if (!root || open.length || root.name !== 'svg') throw new SvgError(BROKEN);
	return { root, loads };
}

/** Past a document type and all that is defined in it. */
function pastDoctype(text: string, from: number): number {
	let inside = false;
	for (let at = from; at < text.length; at++) {
		const c = text[at];
		if (c === '"' || c === "'") {
			at = text.indexOf(c, at + 1);
			if (at < 0) break;
		} else if (inside && text.startsWith('<!--', at)) {
			at = text.indexOf('-->', at + 4);
			if (at < 0) break;
			at += 2;
		} else if (c === '[') inside = true;
		else if (c === ']') inside = false;
		else if (c === '>' && !inside) return at + 1;
	}
	throw new SvgError(BROKEN);
}

/** What each prefix stands for in an element. */
function spacesOf(
	attrs: [string, string][],
	above: ReadonlyMap<string, string>
): ReadonlyMap<string, string> {
	let mine: Map<string, string> | null = null;
	for (const [key, value] of attrs) {
		if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
		const prefix = key.slice(6);
		const usual = Object.hasOwn(USUAL, prefix) ? USUAL[prefix] : OTHER;
		const uri = value.trim();
		mine ??= new Map(above);
		if (mine.size >= MAX_PREFIXES) throw new SvgError(TOO_LARGE);
		mine.set(prefix, Object.hasOwn(SPACES, uri) ? SPACES[uri] : uri.includes('&') ? usual : OTHER);
	}
	return mine ?? above;
}

function named(tag: string, spaces: ReadonlyMap<string, string>, isElement: boolean): string {
	const colon = tag.indexOf(':');
	if (colon < 0) return isElement ? (spaces.get('') ?? '') + tag : tag;
	const prefix = tag.slice(0, colon);
	const space =
		spaces.get(prefix) ?? (Object.hasOwn(USUAL, prefix) && prefix ? USUAL[prefix] : OTHER);
	return space + tag.slice(colon + 1);
}

/** All the text in an element. */
export const textIn = (node: Node): string =>
	node.children.map((c) => (isNode(c) ? textIn(c) : c)).join('');
