// Tiptap writes a paragraph's text as it is typed, but for the marks inside a
// line (stars, brackets and the like). Text that looks like the start of
// another block would come back as that block: "1986. It was a hard year." as a
// list, "# 4" as a heading, a line set in with Tab as code. This escapes what a
// line starts with, so words come back as the words they were. The server's
// writer does the same (escape in server/internal/ydoc/markdown.go).

/** The editor's reader takes any hash mark under a list item's text for a heading. */
const HASH = /^#/;
/** Hash marks, a bullet or a number and its dot, with a space or nothing after. */
const START = /^(?:#{1,6}|[-+]|(\d+)[.)])(?=\s|$)/;
/** The line under a heading. */
const UNDERLINE = /^=+\s*$/;
/** A rule, the line under a heading, or a table's second row. */
const RULE = /^(?=[^-]*-)[-:|\s]+$/;

function line(l: string, first: boolean): string {
	// The first of the white space as a reference holds the rest in place.
	if (l.startsWith('\t')) return '&#9;' + l.slice(1);
	if (l.startsWith(' ')) return '&#32;' + l.slice(1);
	const start = START.exec(l);
	if (start) {
		const at = start[1]?.length ?? 0;
		return `${l.slice(0, at)}\\${l.slice(at)}`;
	}
	if (UNDERLINE.test(l) || (!first && HASH.test(l))) return '\\' + l;
	if (RULE.test(l)) return l.replace('-', '\\-');
	return l;
}

/** A paragraph's Markdown, no line of it read as anything but the paragraph's. */
export const plainLines = (md: string): string =>
	md
		.split('\n')
		// Two line breaks in a row leave a line of only the second's two spaces,
		// which would end the paragraph; a backslash is a line break as well.
		.map((l, i, all) => (l === '  ' && i < all.length - 1 ? '\\' : line(l, i === 0)))
		.join('\n');

/** A heading's text: its leading white space kept, and hash marks at its end not taken as its close. */
export const plainHeading = (text: string): string =>
	text
		.replace(/^\t/, '&#9;')
		.replace(/^ /, '&#32;')
		.replace(/(^|\s)(#+\s*)$/, '$1\\$2');
