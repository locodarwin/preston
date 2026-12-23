// A made-up book that uses everything the editor can write, hostile strings to
// put in it, and a strict XML reader to check what comes out. Only the specs
// import this.
import { deflateSync, crc32 } from 'node:zlib';
import JSZip from 'jszip';
import type { JSONContent } from '@tiptap/core';
import type { Book, BookFile, BookSection, SectionKind, SectionRole } from '../book/types';

export const DATE = new Date('2027-03-04T05:06:07.890Z');

/** A real PNG of one color. */
export function png(width: number, height: number, shade = 120): Uint8Array {
	const chunk = (name: string, data: Uint8Array) => {
		const out = Buffer.alloc(data.length + 12);
		out.writeUInt32BE(data.length, 0);
		out.write(name, 4, 'latin1');
		out.set(data, 8);
		out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
		return out;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(width, 0);
	head.writeUInt32BE(height, 4);
	head.set([8, 0, 0, 0, 0], 8);
	const rows = Buffer.alloc((width + 1) * height, shade);
	for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
	return new Uint8Array(
		Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk('IHDR', head),
			chunk('IDAT', deflateSync(rows)),
			chunk('IEND', new Uint8Array())
		])
	);
}

export const t = (text: string, ...marks: (string | JSONContent)[]): JSONContent => ({
	type: 'text',
	text,
	...(marks.length
		? { marks: marks.map((m) => (typeof m === 'string' ? { type: m } : m)) as never }
		: {})
});
export const link = (href: unknown): JSONContent => ({ type: 'link', attrs: { href } });
export const p = (...content: (string | JSONContent)[]): JSONContent => ({
	type: 'paragraph',
	content: content.map((c) => (typeof c === 'string' ? t(c) : c))
});
export const node = (
	type: string,
	attrs: Record<string, unknown> | null,
	...content: JSONContent[]
): JSONContent => ({ type, ...(attrs ? { attrs } : {}), ...(content.length ? { content } : {}) });
export const h = (level: number, text: string) => node('heading', { level }, t(text));
export const image = (src: string, attrs: Record<string, unknown> = {}) =>
	node('image', { src, alt: null, title: null, size: null, side: null, caption: null, ...attrs });
export const body = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });

let made = 0;
export function section(
	kind: SectionKind,
	title: string,
	more: Partial<Omit<BookSection, 'role'>> & { role?: SectionRole } = {}
): BookSection {
	return {
		id: `s${++made}`,
		kind,
		role: '',
		title,
		numbered: kind === 'chapter' || kind === 'part',
		included: true,
		body: body(),
		children: [],
		...more
	};
}

export function bookOf(sections: BookSection[], more: Partial<Book> = {}): Book {
	return {
		id: '3f0c8a52-6b1d-4c3e-9f77-0a1b2c3d4e5f',
		title: 'The Lamp Keepers',
		subtitle: '',
		author: 'Wren Aldous',
		language: 'en-US',
		description: '',
		series: null,
		cover: null,
		sections,
		image: async () => null,
		...more
	};
}

const li = (...content: JSONContent[]) => node('listItem', null, ...content);
const cell = (text: string, attrs: Record<string, unknown> = {}, type = 'tableCell') =>
	node(type, { colspan: 1, rowspan: 1, colwidth: null, align: null, ...attrs }, p(text));

/** A body with every node and every mark. */
export const everything = (): JSONContent =>
	body(
		node('pageStyle', { font: 'nunito', size: 'large' }),
		p(
			'The lamp went out at ',
			t('nine', 'bold'),
			', and nobody on ',
			t('the quay', 'italic'),
			' saw.'
		),
		p(
			t('Underlined', 'underline'),
			' and ',
			t('struck', 'strike'),
			' and ',
			t('coded', 'code'),
			' and ',
			t('lit', { type: 'highlight', attrs: { color: 'green' } }),
			' and ',
			t('sized', { type: 'textStyle', attrs: { font: 'jetbrains-mono', size: 'large' } }),
			' and ',
			t('all of it', 'bold', 'italic', 'underline'),
			'.'
		),
		p(
			'See ',
			t('the ', link('https://example.com/a?b=1&c=2')),
			t('almanac', 'bold', link('https://example.com/a?b=1&c=2')),
			' or ',
			t('write', link('mailto:keeper@example.com')),
			'.'
		),
		p('One line', { type: 'hardBreak' }, 'and the next.'),
		h(1, 'A heading'),
		p('Under it.'),
		h(3, 'One that skips'),
		node('blockquote', null, p('Keep the light.'), p('Keep it well.')),
		node(
			'bulletList',
			null,
			li(p('Oil')),
			li(p('Wicks'), node('bulletList', null, li(p('Long')), li(p('Short')))),
			li(p('Glass'), p('Handle with care.'))
		),
		node('orderedList', { start: 3, type: null }, li(p('Third')), li(p('Fourth'))),
		node(
			'taskList',
			null,
			node('taskItem', { checked: true }, p('Trim')),
			node('taskItem', { checked: false }, p('Fill'))
		),
		node('codeBlock', { language: 'js' }, t('let a = 1;\n\tif (a < 2) b();')),
		node('horizontalRule', null),
		p('After the break.'),
		node(
			'table',
			null,
			node('tableRow', null, cell('Night', {}, 'tableHeader'), cell('Ships', {}, 'tableHeader')),
			node('tableRow', null, cell('First'), cell('Two')),
			node('tableRow', null, cell('Second'), cell('None'))
		),
		node('callout', { kind: 'warning' }, p('The stair is steep.')),
		node(
			'columns',
			{ layout: '2:1' },
			node('column', null, p('Left side.')),
			node('column', null, p('Right side.'))
		),
		node(
			'fold',
			{ open: false },
			node('foldTitle', null, t('Older notes')),
			p('Kept from before.')
		),
		p(
			image('/pic/lamp', { alt: 'A brass lamp', caption: 'The first lamp', size: 50, side: 'left' })
		),
		p('A mark ', image('/pic/mark', { alt: 'A star' }), ' in the line.')
	);

export const pictureFile = (bytes: Uint8Array): BookFile => ({
	name: 'x.png',
	mime: 'image/png',
	bytes
});

/** Parts, chapters, scenes and both kinds of matter, with pictures and a cover. */
export function fullBook(more: Partial<Book> = {}): Book {
	const files: Record<string, BookFile> = {
		'/pic/lamp': pictureFile(png(640, 480)),
		'/pic/mark': pictureFile(png(24, 24, 40))
	};
	return bookOf(
		[
			section('matter', 'Copyright', {
				role: 'copyright',
				body: body(p('Copyright 2027 Wren Aldous. All rights reserved.'))
			}),
			section('matter', 'Dedication', { role: 'dedication', body: body(p('For the watch.')) }),
			section('matter', '', { role: 'foreword', body: body(p('A word before.')) }),
			section('part', 'Low Water', {
				children: [
					section('chapter', 'The Quay', {
						children: [
							section('scene', 'Nine o\u2019clock', { body: everything() }),
							section('scene', 'Cut from the book', { included: false, body: body(p('SECRET')) }),
							section('scene', 'Ten o\u2019clock', { body: body(p('It was dark by ten.')) })
						]
					}),
					section('chapter', '', { body: body(p('A chapter with no title.')) })
				]
			}),
			section('part', 'High Water', {
				children: [
					section('chapter', 'An Interlude', {
						role: 'interlude',
						body: body(p('Between the tides.'))
					}),
					section('chapter', 'The Return', {
						body: body(p('She came back.'), node('horizontalRule', null), p('And stayed.'), p())
					})
				]
			}),
			section('matter', 'About Wren', { role: 'about-author', body: body(p('Wren keeps bees.')) })
		],
		{
			subtitle: 'A Novel of the Coast',
			description: 'Two keepers, one light.\n\nA winter to get through.',
			series: { name: 'The Coast Books', number: '2' },
			cover: pictureFile(png(600, 900, 60)),
			image: async (src) => files[src] ?? null,
			...more
		}
	);
}

/** Strings that break files which trust them. */
export const HOSTILE = [
	'<script>alert(1)</script>',
	'"><img src=x onerror=alert(1)>',
	']]>&amp;&#0;<!--',
	'a\u0000b\u0008c\u001bd\ufffee\uffff',
	'half \ud83d pair \udc00',
	'../../etc/passwd',
	'C:\\Windows\\con',
	'{{x}} ${x} %s \\u0000',
	'---\ntitle: "x"',
	'\u202egnp.exe'
];

export const BAD_LINKS = [
	'javascript:alert(1)',
	' java\nscript:alert(1)',
	'JAVASCRIPT:alert(1)',
	'data:text/html,<script>1</script>',
	'vbscript:x',
	'file:///etc/passwd',
	'//evil.example/x',
	'/\\evil.example',
	'http://',
	'relative/page.html',
	'\u0001javascript:alert(1)',
	123,
	null,
	{ toString: 'x' }
];

export async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
	const zip = await JSZip.loadAsync(bytes);
	const out = new Map<string, Uint8Array>();
	for (const [name, file] of Object.entries(zip.files))
		out.set(name, await file.async('uint8array'));
	return out;
}

/** The files of a zip whose names match, as text. */
export async function unzipText(bytes: Uint8Array, names = /./): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const [name, data] of await unzip(bytes))
		if (names.test(name)) out[name] = new TextDecoder().decode(data);
	return out;
}

export interface Element {
	name: string;
	attrs: Record<string, string>;
	children: (Element | string)[];
}

const NAME = '[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?';
const TAG = new RegExp(`^<(/?)(${NAME})((?:\\s+${NAME}="[^"<]*")*)\\s*(/?)>`);
const ENTITY = /&(?:amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-f]+));/gi;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const NOT_XML =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function decode(text: string): string {
	if (/&/.test(text.replace(ENTITY, ''))) throw new Error(`A bare & in: ${text.slice(0, 80)}`);
	const out = text.replace(ENTITY, (whole, dec, hex) =>
		dec || hex
			? String.fromCodePoint(parseInt(dec ?? hex, dec ? 10 : 16))
			: NAMED[whole.slice(1, -1).toLowerCase()]
	);
	if (NOT_XML.test(out)) throw new Error(`A character XML forbids in: ${JSON.stringify(out)}`);
	return out;
}

/** Reads XML and throws at anything not well formed, undeclared prefixes included. */
export function parseXml(xml: string): Element {
	let rest = xml.replace(/^<\?xml [^>]*\?>\s*/, '').replace(/^<!DOCTYPE html>\s*/, '');
	const root: Element = { name: '', attrs: {}, children: [] };
	const open: { element: Element; prefixes: Set<string> }[] = [
		{ element: root, prefixes: new Set(['xml']) }
	];
	while (rest) {
		const top = open[open.length - 1];
		const text = /^[^<]+/.exec(rest)?.[0];
		if (text) {
			if (text.includes(']]>')) throw new Error('A bare ]]>');
			top.element.children.push(decode(text));
			rest = rest.slice(text.length);
			continue;
		}
		const tag = TAG.exec(rest);
		if (!tag) throw new Error(`Not a tag: ${rest.slice(0, 80)}`);
		rest = rest.slice(tag[0].length);
		const [, close, name, attributes, empty] = tag;
		if (close) {
			if (open.pop()!.element.name !== name || !open.length)
				throw new Error(`</${name}> closes <${top.element.name}>`);
			continue;
		}
		const attrs: Record<string, string> = {};
		const prefixes = new Set(top.prefixes);
		for (const [, key, value] of attributes.matchAll(new RegExp(`(${NAME})="([^"]*)"`, 'g'))) {
			if (key in attrs) throw new Error(`${key} twice on <${name}>`);
			attrs[key] = decode(value);
			if (key.startsWith('xmlns:')) prefixes.add(key.slice(6));
		}
		for (const key of [name, ...Object.keys(attrs)]) {
			const prefix = /^(.+):/.exec(key)?.[1];
			if (prefix && prefix !== 'xmlns' && !prefixes.has(prefix))
				throw new Error(`Nothing declares ${prefix}: in <${name}>`);
		}
		const element: Element = { name, attrs, children: [] };
		top.element.children.push(element);
		if (!empty) open.push({ element, prefixes });
	}
	const roots = root.children.filter((c) => typeof c !== 'string');
	if (open.length !== 1 || roots.length !== 1) throw new Error('Not one closed root element');
	return roots[0];
}

/** Every element of a name in a tree, in order. */
export function all(from: Element, name: string): Element[] {
	const out: Element[] = [];
	const visit = (e: Element) => {
		if (e.name === name) out.push(e);
		for (const c of e.children) if (typeof c !== 'string') visit(c);
	};
	visit(from);
	return out;
}

export const textOf = (e: Element): string =>
	e.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
