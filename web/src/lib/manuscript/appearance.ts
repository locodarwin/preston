// How the page looks while writing, apart from how the finished book will:
// typeface, size, line height, width, and what parts one paragraph from the
// next. Set as CSS variables on the editor (manuscript.css reads them), so a
// change redraws nothing in the text.
import { FONT_STACKS, PAGE_FONTS, type PageFont } from '../docs/formatting';

export interface Appearance {
	/** A typeface, or null for the theme's page font. */
	font: PageFont | null;
	/** Pixels, before the app's own text size. */
	size: number;
	lineHeight: number;
	/** The text's width, in characters. */
	width: number;
	/** An indent on each paragraph after the first, or a space between them. */
	paragraphs: 'indent' | 'space';
	align: 'left' | 'justify';
	/** Dims all but the paragraph or sentence being written. */
	dim: 'off' | 'paragraph' | 'sentence';
	/** Keeps the line being written at one height. */
	typewriter: boolean;
	numbers: 'words' | 'digits' | 'roman' | 'none';
	sceneTitles: boolean;
}

export const DEFAULTS: Appearance = {
	font: 'source-serif',
	size: 19,
	lineHeight: 1.7,
	width: 66,
	paragraphs: 'indent',
	align: 'left',
	dim: 'off',
	typewriter: false,
	numbers: 'words',
	sceneTitles: false
};

export const LIMITS = {
	size: [12, 40],
	lineHeight: [1.1, 2.6],
	width: [30, 120]
} as const;

const within = (v: unknown, [min, max]: readonly [number, number], or: number) =>
	typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : or;
const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T =>
	all.includes(v as T) ? (v as T) : or;

/** Settings read from storage or another device: anything odd is the default. */
export function readAppearance(v: unknown): Appearance {
	const a = (typeof v === 'object' && v ? v : {}) as Partial<Record<keyof Appearance, unknown>>;
	return {
		font: PAGE_FONTS.includes(a.font as PageFont) ? (a.font as PageFont) : null,
		size: within(a.size, LIMITS.size, DEFAULTS.size),
		lineHeight: within(a.lineHeight, LIMITS.lineHeight, DEFAULTS.lineHeight),
		width: within(a.width, LIMITS.width, DEFAULTS.width),
		paragraphs: oneOf(a.paragraphs, ['indent', 'space'], DEFAULTS.paragraphs),
		align: oneOf(a.align, ['left', 'justify'], DEFAULTS.align),
		dim: oneOf(a.dim, ['off', 'paragraph', 'sentence'], DEFAULTS.dim),
		typewriter: a.typewriter === true,
		numbers: oneOf(a.numbers, ['words', 'digits', 'roman', 'none'], DEFAULTS.numbers),
		sceneTitles: a.sceneTitles === true
	};
}

/** The CSS variables for a setting. */
export function cssVars(a: Appearance): Record<string, string> {
	return {
		'--ms-font': a.font ? FONT_STACKS[a.font] : 'var(--font-page)',
		'--ms-size': `calc(${a.size}px * var(--ui-scale, 1))`,
		'--ms-leading': String(a.lineHeight),
		// The app's faces average a little under half an em a character.
		'--ms-width': `calc(${a.width} * 0.47 * ${a.size}px * var(--ui-scale, 1))`,
		'--ms-indent': a.paragraphs === 'indent' ? '1.6em' : '0',
		'--ms-gap': a.paragraphs === 'indent' ? '0' : '0.8em',
		'--ms-align': a.align === 'justify' ? 'justify' : 'start'
	};
}
