// Words in shapes: their size, the lines they break into and the room they have.
import { GRID, isLine, takesWords, textSize, type Font, type Shape } from './model';
import { textRoom } from './outlines';

/** How wide a text is, in the font it is in. */
export type Measure = (text: string, size: number, bold: boolean, font?: Font) => number;

/** A rough width for text, where nothing can measure it. */
export const roughMeasure: Measure = (text, size, bold) => text.length * size * (bold ? 0.6 : 0.55);

/** Text broken into lines that fit a width, at its own line breaks and between words. */
export function wrapText(
	text: string,
	width: number,
	size: number,
	bold: boolean,
	measure: Measure,
	font?: Font
) {
	const lines: string[] = [];
	for (const para of text.split('\n')) {
		const words = para.split(/(\s+)/).filter((w) => w !== '');
		let line = '';
		for (const w of words) {
			const next = line + w;
			if (line && measure(next.trimEnd(), size, bold, font) > width) {
				lines.push(line.trimEnd());
				line = w.trimStart();
			} else line = next;
			// A word longer than the width is broken where it must be.
			for (;;) {
				const cut = fitting(line, (part) => measure(part, size, bold, font) <= width);
				if (cut >= line.length) break;
				lines.push(line.slice(0, cut));
				line = line.slice(cut);
			}
		}
		lines.push(line.trimEnd());
	}
	return lines;
}

/**
 * How many letters of a word fit, one at the least. It tries twice as many each time and then
 * halves, as measuring a long word a letter shorter each time takes seconds.
 */
function fitting(word: string, fits: (part: string) => boolean): number {
	let least = 1;
	let most = 2;
	while (most <= word.length && fits(word.slice(0, most))) {
		least = most;
		if (most === word.length) return most;
		most = Math.min(word.length, most * 2);
	}
	while (most - least > 1) {
		const half = (least + most) >> 1;
		if (fits(word.slice(0, half))) least = half;
		else most = half;
	}
	return least;
}

export const lineHeight = (size: number) => Math.round(size * 1.3);

/** The styles words can be given in one go. */
export const TEXT_STYLES = [
	{ id: 'title', name: 'Title', px: 28, bold: true },
	{ id: 'heading', name: 'Heading', px: 20, bold: true },
	{ id: 'body', name: 'Text', px: 16 },
	{ id: 'small', name: 'Small', px: 13 },
	{ id: 'code', name: 'Code', px: 14, font: 'mono' }
] as const satisfies readonly { id: string; name: string; px: number; bold?: true; font?: Font }[];

/** Which of them a shape's words are in, or null for a look of their own. */
export function textStyleOf(s: Shape): (typeof TEXT_STYLES)[number] | null {
	return (
		TEXT_STYLES.find(
			(t) =>
				t.px === textSize(s) &&
				!!('bold' in t) === !!s.style.bold &&
				('font' in t ? t.font : undefined) === s.style.font
		) ?? null
	);
}

/** How tall a shape must be for its words, at least as tall as it is: shapes grow for them. */
export function heightFor(s: Shape, measure: Measure): number {
	if (!s.text.trim() || isLine(s.kind) || !takesWords(s.kind)) return s.box.h;
	const size = textSize(s);
	const room = textRoom(s);
	const lines = wrapText(s.text, room.w, size, !!s.style.bold, measure, s.style.font).length;
	const need = lines * lineHeight(size) + (s.box.h - room.h);
	return Math.max(s.box.h, Math.ceil(need / GRID) * GRID);
}
