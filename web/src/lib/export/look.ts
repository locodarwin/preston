// How exported books look: little enough that a reader's own settings for
// font, size, spacing and color win.
import { HIGHLIGHT_HEX, SIZE_SCALE } from './editorNames';

export type Paragraphs = 'indented' | 'spaced';

/** The styles an EPUB's pages and the one web page share. */
export function bookStyles(paragraphs: Paragraphs = 'indented'): string {
	const words =
		paragraphs === 'spaced'
			? 'p { margin: 0 0 0.8em; }'
			: 'p { margin: 0; text-indent: 1.5em; }\np.first { text-indent: 0; }';
	const highlights = Object.entries(HIGHLIGHT_HEX)
		.map(([name, hex]) => `mark.${name} { background-color: ${hex}; color: #1c1917; }`)
		.join('\n');
	const sizes = Object.entries(SIZE_SCALE)
		.map(([name, scale]) => `.size-${name} { font-size: ${scale}em; }`)
		.join('\n');
	return `${words}
p.blank, li p, td p, th p, figure p { text-indent: 0; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.5em 0 0.75em; text-align: start; page-break-after: avoid; break-after: avoid; }
.heading { text-align: center; margin: 2em 0 1.5em; }
.heading .number { display: block; font-size: 0.75em; font-weight: normal; margin-bottom: 0.4em; }
.heading .title { display: block; }
.break { margin: 1.5em 0; text-align: center; text-indent: 0; }
hr.break { border: 0; height: 1em; }
.title-page { text-align: center; margin-top: 20%; }
.title-page h1 { text-align: center; }
.title-page p { text-indent: 0; margin: 1em 0; }
.subtitle { font-size: 1.2em; }
.dedication, .epigraph { margin: 20% 10% 0; }
.dedication p, .epigraph p { text-indent: 0; }
.dedication { text-align: center; }
.copyright { font-size: 0.85em; }
.copyright p { margin: 0 0 0.8em; text-indent: 0; }
blockquote { margin: 1em 2em; }
ul, ol { margin: 1em 0; }
li ul, li ol { margin: 0; }
ul.tasks { list-style: none; }
pre { font-family: monospace; font-size: 0.85em; margin: 1em 0; white-space: pre-wrap; }
code, .font-mono { font-family: monospace; }
.font-sans { font-family: sans-serif; }
.font-serif { font-family: serif; }
figure { margin: 1em 0; page-break-inside: avoid; break-inside: avoid; }
figcaption { font-size: 0.85em; margin-top: 0.5em; }
img { max-width: 100%; height: auto; }
.align-left { text-align: left; }
.align-center { text-align: center; }
.align-right { text-align: right; }
table { border-collapse: collapse; margin: 1em 0; }
td, th { border: 1px solid; padding: 0.3em 0.6em; vertical-align: top; }
th { text-align: start; }
.callout, .fold { border: 1px solid; margin: 1em 0; padding: 0.8em 1em; }
${sizes}
${highlights}
`;
}
