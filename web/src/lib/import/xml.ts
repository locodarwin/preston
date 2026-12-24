// A small reader of XML, for the parts of a Word file. No DOM, so it runs in a
// worker, and nothing in it expands or loads: a document type is refused, and
// only XML's own five entities and numbered characters mean anything. Names
// lose their prefix (w:p is p).
import { ImportError } from './common';

export interface XmlElement {
	name: string;
	attrs: Record<string, string>;
	children: (XmlElement | string)[];
}

/** The deepest elements go, and the most of them one part may have. */
const MAX_DEPTH = 256;
const MAX_ELEMENTS = 20_000_000;

const bad = () => new ImportError('That file is damaged, so it could not be read.');

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function unescapeXml(s: string): string {
	if (!s.includes('&')) return s;
	return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
		if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : all;
		const code = dec ? Number(dec) : parseInt(hex, 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
	});
}

const local = (name: string) => name.slice(name.indexOf(':') + 1);
const ATTRIBUTE = /([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Where a tag ends: its first > outside a quoted value. */
function tagEnd(xml: string, from: number): number {
	for (let i = from; i < xml.length; i++) {
		const c = xml.charCodeAt(i);
		if (c === 62 /* > */) return i;
		if (c !== 34 /* " */ && c !== 39 /* ' */) continue;
		i = xml.indexOf(c === 34 ? '"' : "'", i + 1);
		if (i < 0) break;
	}
	throw bad();
}

const NO_ATTRS: Record<string, string> = Object.freeze(Object.create(null));

function attributes(s: string): Record<string, string> {
	if (!s.includes('=')) return NO_ATTRS;
	const out: Record<string, string> = Object.create(null);
	for (const m of s.matchAll(ATTRIBUTE))
		if (!m[1].startsWith('xmlns')) out[local(m[1])] = unescapeXml(m[2] ?? m[3]);
	return out;
}

/**
 * The elements inside the first element of the given name, one at a time and
 * each whole, so that a long document is never in memory all at once. With no
 * name, the document's own element.
 */
export function* elementsIn(
	xml: string,
	parent?: string
): Generator<{ element: XmlElement; at: number }> {
	const stack: XmlElement[] = [];
	let within = parent === undefined;
	let outside = 0;
	let count = 0;
	let i = 0;
	const n = xml.length;
	while (i < n) {
		const lt = xml.indexOf('<', i);
		const stop = lt < 0 ? n : lt;
		if (stop > i && stack.length)
			stack[stack.length - 1].children.push(unescapeXml(xml.slice(i, stop)));
		if (lt < 0) break;
		const c = xml.charCodeAt(lt + 1);
		if (c === 33 /* ! */) {
			if (xml.startsWith('<!--', lt)) {
				i = xml.indexOf('-->', lt + 4) + 3;
				if (i < 3) throw bad();
			} else if (xml.startsWith('<![CDATA[', lt)) {
				const end = xml.indexOf(']]>', lt + 9);
				if (end < 0) throw bad();
				if (stack.length) stack[stack.length - 1].children.push(xml.slice(lt + 9, end));
				i = end + 3;
			} else throw new ImportError('That file defines its own XML, so it was not read.');
			continue;
		}
		if (c === 63 /* ? */) {
			i = xml.indexOf('?>', lt) + 2;
			if (i < 2) throw bad();
			continue;
		}
		const gt = tagEnd(xml, lt + 1);
		if (c === 47 /* / */) {
			const name = local(xml.slice(lt + 2, gt).trim());
			i = gt + 1;
			if (!stack.length) {
				if (parent !== undefined && within) return;
				outside--;
				continue;
			}
			const done = stack.pop()!;
			if (done.name !== name) throw bad();
			if (!stack.length) yield { element: done, at: i };
			continue;
		}
		let tag = xml.slice(lt + 1, gt);
		i = gt + 1;
		const empty = tag.endsWith('/');
		if (empty) tag = tag.slice(0, -1);
		const space = tag.search(/\s/);
		const name = local(space < 0 ? tag : tag.slice(0, space));
		if (++count > MAX_ELEMENTS) throw new ImportError('That file is larger than an import takes.');
		if (!within) {
			if (name === parent) {
				if (empty) return;
				within = true;
			} else if (!empty && ++outside > MAX_DEPTH) throw bad();
			continue;
		}
		const element: XmlElement = {
			name,
			attrs: space < 0 ? NO_ATTRS : attributes(tag.slice(space)),
			children: []
		};
		if (stack.length) stack[stack.length - 1].children.push(element);
		if (!empty) {
			if (stack.push(element) > MAX_DEPTH)
				throw new ImportError('That file is nested deeper than an import takes.');
		} else if (!stack.length) yield { element, at: i };
	}
	if (stack.length) throw bad();
}

export function parseXml(xml: string): XmlElement {
	for (const { element } of elementsIn(xml)) return element;
	throw bad();
}

export const kids = (e: XmlElement | undefined, name?: string): XmlElement[] =>
	(e?.children ?? []).filter(
		(c): c is XmlElement => typeof c !== 'string' && (name === undefined || c.name === name)
	);

/** The first child of this name, and of the next name in it, and so on. */
export function child(e: XmlElement | undefined, ...names: string[]): XmlElement | undefined {
	let at = e;
	for (const name of names)
		at = at?.children.find((c): c is XmlElement => typeof c !== 'string' && c.name === name);
	return at;
}

/** All of the elements of these names, however deep. */
export function* descendants(e: XmlElement, ...names: string[]): Generator<XmlElement> {
	for (const c of e.children) {
		if (typeof c === 'string') continue;
		if (names.includes(c.name)) yield c;
		yield* descendants(c, ...names);
	}
}

export const textIn = (e: XmlElement): string =>
	e.children.map((c) => (typeof c === 'string' ? c : textIn(c))).join('');
