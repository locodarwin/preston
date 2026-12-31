// Draws math from LaTeX, with KaTeX and its fonts: a browser's own way to draw it leaves out
// what the device has no font for, such as a root's sign. Screen readers get MathML. Loaded
// once a note has math.
//
// What it draws may have been written by anyone. KaTeX is told to trust none of it, so what
// would make a link, a picture, HTML or a style is an error, and to stop where a definition
// goes on for ever. It makes elements, and nothing is read as HTML.
import katex from 'katex';
import 'katex/dist/katex.min.css';

/** Longer than this is no formula, and could hold the page up. */
const LONGEST = 5000;

/**
 * How deep what is drawn may go. A browser lays elements out one within another, and a page
 * with some thousand of them ends there. A fraction in a fraction is seven deeper, so this
 * is far past any formula there is.
 */
const DEEPEST = 300;
const TOO_DEEP = 'This has too much within itself to draw.';

/** Refuses elements that go too deep, before they are in the page. */
function notTooDeep(top: Element) {
	let depth = 0;
	for (let at: Element | null = top; at;) {
		if (depth > DEEPEST) throw new Error(TOO_DEEP);
		if (at.firstElementChild) {
			at = at.firstElementChild;
			depth++;
			continue;
		}
		while (at && at !== top && !at.nextElementSibling) {
			at = at.parentElement;
			depth--;
		}
		at = !at || at === top ? null : at.nextElementSibling;
	}
}

export const HOW = {
	output: 'htmlAndMathml',
	throwOnError: true,
	trust: false,
	strict: 'ignore',
	maxExpand: 500,
	maxSize: 20
} as const;

export function drawMath(source: string, isBlock: boolean): Element {
	if (source.length > LONGEST) throw new Error('This is too long to draw.');
	// Most of them show in their braces, before KaTeX has read any of it.
	let braces = 0;
	for (const c of source)
		if ((braces += c === '{' ? 1 : c === '}' ? -1 : 0) > 100) throw new Error(TOO_DEEP);
	const into = document.createElement('span');
	katex.render(source, into, { ...HOW, displayMode: isBlock });
	notTooDeep(into);
	return into;
}

export const mathMistake = (e: unknown): string =>
	(e instanceof Error ? e.message : String(e)).replace(/^KaTeX parse error:\s*/, '');
