// A text out of a file somebody else may have made, held to what the editor
// can show: node and mark types it knows, attributes that are plain values,
// links that lead somewhere safe, and pictures that came in the same file.
import { getSchema, type JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { docExtensions } from '../docs/extensions';
import { cleanText } from '../import/common';

export interface Places {
	/** Where a picture is kept now, or null when it did not come along. */
	picture: (src: string) => string | null;
	/** Where a link leads now, or null for one to drop. */
	link: (href: string) => string | null;
}

const DEEPEST = 60;
const LONGEST_VALUE = 20_000;

let schema: Schema | undefined;
const known = () => (schema ??= getSchema(docExtensions()));

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function plain(v: unknown): unknown {
	if (typeof v === 'string') return v.length > LONGEST_VALUE ? undefined : cleanText(v);
	if (v === null || typeof v === 'boolean') return v;
	if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
	// Column widths are a list of numbers.
	if (Array.isArray(v) && v.length < 100 && v.every((n) => typeof n === 'number')) return v;
	return undefined;
}
function attrsOf(given: unknown, names: Iterable<string>): Loose {
	const from = isObject(given) ? given : {};
	const out: Loose = {};
	for (const name of names) {
		if (!Object.hasOwn(from, name)) continue;
		const v = plain(from[name]);
		if (v !== undefined) out[name] = v;
	}
	return out;
}

class Checker {
	constructor(private places: Places) {}

	private marks(given: unknown): JSONContent['marks'] {
		if (!Array.isArray(given)) return [];
		const out: NonNullable<JSONContent['marks']> = [];
		for (const m of given.slice(0, 50)) {
			if (!isObject(m) || typeof m.type !== 'string') continue;
			const type = Object.hasOwn(known().marks, m.type) ? known().marks[m.type] : undefined;
			if (!type) continue;
			const attrs = attrsOf(m.attrs, Object.keys(type.spec.attrs ?? {}));
			if (m.type === 'link') {
				const href = typeof attrs.href === 'string' ? this.places.link(attrs.href) : null;
				if (!href) continue;
				attrs.href = href;
			}
			out.push({ type: m.type, attrs });
		}
		return out;
	}

	private nodes(given: unknown, depth: number): JSONContent[] {
		if (depth > DEEPEST) throw new RangeError('Too deep.');
		if (!Array.isArray(given)) return [];
		return given.flatMap((n) => this.node(n, depth));
	}

	node(n: unknown, depth: number): JSONContent[] {
		if (!isObject(n) || typeof n.type !== 'string') return [];
		const marks = this.marks(n.marks);
		const marked = marks?.length ? { marks } : {};
		if (n.type === 'text') {
			const text = typeof n.text === 'string' ? cleanText(n.text) : '';
			return text ? [{ type: 'text', text, ...marked }] : [];
		}
		const type = Object.hasOwn(known().nodes, n.type) ? known().nodes[n.type] : undefined;
		// The text of something not known stays.
		if (!type) return this.nodes(n.content, depth + 1);
		const attrs = attrsOf(n.attrs, Object.keys(type.spec.attrs ?? {}));
		if (n.type === 'image') {
			const src = typeof attrs.src === 'string' ? this.places.picture(attrs.src) : null;
			if (!src) return [{ type: 'text', text: `[${attrs.alt || 'Picture'}]`, ...marked }];
			attrs.src = src;
		}
		const content = this.nodes(n.content, depth + 1);
		return [{ type: n.type, attrs, ...marked, ...(content.length ? { content } : {}) }];
	}
}

/** The text as the editor can hold it, or null when it can't be made that. */
export function safeDoc(given: unknown, places: Places): JSONContent | null {
	try {
		if (!isObject(given) || given.type !== 'doc') return null;
		const [doc] = new Checker(places).node(given, 0);
		if (!doc.content) doc.content = [{ type: 'paragraph' }];
		const node = known().nodeFromJSON(doc);
		node.check();
		return node.toJSON() as JSONContent;
	} catch {
		return null;
	}
}
