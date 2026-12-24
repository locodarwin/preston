// Draws math from LaTeX, with KaTeX, as MathML: the browser's own way to show it, which takes
// no fonts or styles and which screen readers read. Loaded once a note has math.
//
// What it draws may have been written by anyone. KaTeX is told to trust none of it, so what
// would make a link, a picture, HTML or a style is an error, and to stop where a definition
// goes on for ever. It makes elements, and nothing is read as HTML.
import katex from 'katex';

/** Longer than this is no formula, and could hold the page up. */
const LONGEST = 5000;

export const HOW = {
	output: 'mathml',
	throwOnError: true,
	trust: false,
	strict: 'ignore',
	maxExpand: 500,
	maxSize: 20
} as const;

export function drawMath(source: string, isBlock: boolean): Element {
	if (source.length > LONGEST) throw new Error('This is too long to draw.');
	const into = document.createElement('span');
	katex.render(source, into, { ...HOW, displayMode: isBlock });
	const math = into.querySelector('math');
	if (!math) throw new Error('This could not be drawn.');
	return math;
}

export const mathMistake = (e: unknown): string =>
	(e instanceof Error ? e.message : String(e)).replace(/^KaTeX parse error:\s*/, '');
