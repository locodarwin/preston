// Draws a Word file into a frame of its own, with docx-preview, which brings no
// limits: it is given a file that was made ready for it (word.ts), and every element it
// asks for is made here, in the frame, from a list of what a document can hold. Once that
// is too many, or takes too long, the drawing ends where it is.
import { parseAsync, renderDocument, type WordDocument } from 'docx-preview';
import { OfficeError } from './office';
import { safeAddress } from './word';
import { safeRules, safeStyle } from './wordCss';
import { drawnColor, drawnStyle } from './wordXml';

/** The most elements that are drawn, and how long that may take, in milliseconds. */
export const DRAW_LIMITS = { nodes: 60_000, time: 1_500 };

/** Word has no more columns in a table than this. A cell across more would make them up. */
const COLUMNS = 63;

const HTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const MATH = 'http://www.w3.org/1998/Math/MathML';
const TAGS: Record<string, Set<string>> = {
	[HTML]: new Set(
		'a article br col colgroup del div footer header img ins li ol p section span style sub sup table td tr wbr'.split(
			' '
		)
	),
	[SVG]: new Set(['svg', 'g', 'rect', 'ellipse', 'line', 'image', 'foreignObject']),
	[MATH]: new Set(
		'math mfrac mi mn mo mover mroot mrow ms msqrt mspace msub msubsup msup mstyle mtable mtd mtext mtr munder munderover'.split(
			' '
		)
	)
};
/** What an element has beside its class, style and children. The rest is nothing that shows. */
const PROPS = new Set(['id', 'lang', 'dateTime', 'colSpan']);

/**
 * Text in no space at all would have a line for each letter, and a browser takes seconds over
 * a million lines. So long text always has some width, whatever its page, margins, columns,
 * indents and cells leave it. Short text may well be in a narrow place, such as a large first
 * letter, a number in a table or a word in a box, and has it as the file says, until there is
 * a lot of that.
 */
const ROOMY = `section.docx > * { min-width: 96px; }
section.docx > article[style*='column-count'] { column-width: 64px; }
section.docx p.roomy { min-width: 96px; }
section.docx :is(td, svg) p.roomy { min-width: 64px; }`;
/** The letters of a paragraph that is long, and those of all the others before they count as long. */
const SHORT = { letters: 200, all: 100_000 };
function giveRoom(made: DocumentFragment) {
	let all = 0;
	for (const p of made.querySelectorAll('p')) {
		const letters = p.textContent.length;
		if (letters > SHORT.letters || (all += letters) > SHORT.all) p.classList.add('roomy');
	}
}

/**
 * What the frame starts as: a place for the document's styles and one for the document. Its
 * policy lets it fetch nothing from anywhere, whatever a style or an element asks for, but
 * the app's own fonts; pictures are those of the file, handed over by this page.
 */
export const shell = (
	origin = location.origin
) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src blob:; font-src ${origin}/_app/; form-action 'none'; base-uri 'none'">
<meta http-equiv="x-dns-prefetch-control" content="off"><meta name="referrer" content="no-referrer"><title></title><style>${ROOMY}</style></head>
<body><main></main></body></html>`;

type Asked = string | Node | { [key: string]: unknown };
const isNode = (x: object): x is Node => 'nodeType' in x;

/** Makes what docx-preview asks for, in the frame's document, for as long as the limits hold. */
function maker(doc: Document, limits: typeof DRAW_LIMITS, stopped: () => boolean) {
	let nodes = 0;
	let sheets = 0;
	const until = performance.now() + limits.time;
	const make = (asked: Asked): Node => {
		if (typeof asked === 'object' && isNode(asked)) return asked;
		if (++nodes > limits.nodes || performance.now() > until || stopped())
			throw new OfficeError('large');
		if (typeof asked !== 'object') return doc.createTextNode(String(asked));
		const { ns = HTML, tagName, className, style, children, ...props } = asked;
		const into = (parent: Node) => {
			for (const c of (children ?? []) as Asked[]) if (c != null) parent.appendChild(make(c));
			return parent;
		};
		if (tagName === '#comment') return doc.createComment('');
		if (tagName === '#fragment') return into(doc.createDocumentFragment());
		if (!TAGS[String(ns)]?.has(String(tagName))) return into(doc.createDocumentFragment());
		if (tagName === 'style') {
			const el = doc.createElement('style');
			const css = ((children ?? []) as string[]).join('');
			// The first is docx-preview's own, with nothing of the file in it.
			el.textContent = sheets++ ? safeRules(css) : css;
			return el;
		}
		const el = doc.createElementNS(String(ns), String(tagName)) as HTMLElement;
		if (className) el.setAttribute('class', String(className));
		if (typeof style === 'string') el.setAttribute('style', drawnStyle(style));
		else if (style)
			for (const [key, value] of safeStyle(style as object)) el.style.setProperty(key, value);
		for (const [key, value] of Object.entries(props))
			if (value !== undefined && PROPS.has(key))
				(el as never as Record<string, unknown>)[key] = value;
		if (tagName === 'a') link(el as HTMLAnchorElement, props.href);
		if (tagName === 'img') {
			(el as HTMLImageElement).decoding = 'async';
			(el as HTMLImageElement).alt = '';
		}
		return into(el);
	};
	return make;
}

/** Keeps a link only to the web, email, or a place in the document. */
function link(a: HTMLAnchorElement, to: unknown) {
	const href = typeof to === 'string' ? to : '';
	if (/^#./.test(href)) return a.setAttribute('href', href);
	const address = safeAddress(href);
	if (!address) return;
	a.href = address;
	if (address.startsWith('mailto:')) return;
	a.target = '_blank';
	a.rel = 'noopener noreferrer';
}

/** Draws a file into the frame, as pages or as running text. What this gives lets go of its pictures. */
export async function drawWord(
	doc: Document,
	bytes: Uint8Array,
	{
		paged,
		stopped = () => false,
		limits = DRAW_LIMITS
	}: {
		paged: boolean;
		stopped?: () => boolean;
		limits?: typeof DRAW_LIMITS;
	}
): Promise<() => void> {
	const options = {
		className: 'docx',
		inWrapper: paged,
		breakPages: paged,
		ignoreWidth: !paged,
		ignoreHeight: !paged,
		ignoreFonts: true,
		ignoreLastRenderedPageBreak: true,
		useBase64URL: false,
		renderAltChunks: false,
		renderChanges: true,
		renderComments: false,
		renderHeaders: paged,
		renderFooters: paged,
		renderFootnotes: true,
		renderEndnotes: true
	};
	const read = await parseAsync(bytes, options);
	const letGo = onePerPicture(read);
	const nothing = () => {};
	try {
		await turn();
		if (stopped()) return nothing;
		const h = maker(doc, limits, stopped);
		const drawn = (await renderDocument(read, { ...options, h } as typeof options)) as Node[];
		const made = doc.createDocumentFragment();
		made.append(...drawn);
		// docx-preview gives a cell its width across after it has asked for it.
		for (const td of made.querySelectorAll('td')) if (td.colSpan > COLUMNS) td.colSpan = COLUMNS;
		for (const el of made.querySelectorAll('svg *')) onlyDrawn(el);
		giveRoom(made);
		// Laying it out is as much work again.
		await turn();
		if (stopped()) return nothing;
		doc.querySelector('main')!.replaceChildren(made);
		return letGo.later();
	} finally {
		letGo.now();
	}
}

/** What a shape of an older drawing has: docx-preview sets this itself, some of it as the file has it. */
const DRAWN = new Set('width height x1 y1 x2 y2 cx cy rx ry class style stroke-width'.split(' '));
function onlyDrawn(el: Element) {
	if (el.namespaceURI !== SVG) return;
	for (const { name, value } of [...el.attributes]) {
		if (DRAWN.has(name) && !/[(:]/.test(name === 'style' ? '' : value)) continue;
		if ((name === 'fill' || name === 'stroke') && drawnColor(value) === value) continue;
		if (name !== 'href' || !value.startsWith('blob:')) el.removeAttribute(name);
	}
}

/** Lets the page answer whatever came in the meantime. */
const turn = () => new Promise((ok) => setTimeout(ok));

/**
 * Has docx-preview make one address for a picture, however often it is used: it makes one
 * for each time, and a browser then reads the picture anew for each. Lets go of them all
 * now, unless that was put off.
 */
function onePerPicture(read: WordDocument) {
	const made = new Map<string, Promise<string | null>>();
	let kept = false;
	for (const [name, from] of [
		['loadDocumentImage', 'documentPart'],
		['loadNumberingImage', 'numberingPart']
	]) {
		const load = read[name].bind(read);
		read[name] = (id: string, part?: unknown) => {
			const path: string = read.getPathById(part ?? read[from], id) ?? '';
			if (!made.has(path)) made.set(path, load(id, part));
			// One that was left out has no address: "null" would be asked for as one.
			return made.get(path)!.then((src) => src ?? Promise.reject(new Error('No picture')));
		};
	}
	const drop = () => {
		for (const at of made.values())
			void at.then(
				(src) => src && URL.revokeObjectURL(src),
				() => {}
			);
	};
	return {
		now: () => {
			if (!kept) drop();
		},
		later: () => {
			kept = true;
			return drop;
		}
	};
}
