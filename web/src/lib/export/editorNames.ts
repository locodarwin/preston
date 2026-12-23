// The names the editor's formatting goes by, without the editor: an export
// needs them where docs/formatting.ts and docs/extensions.ts, which hold them,
// would bring the whole editor along. editorNames.spec.ts keeps the two alike.
import type { CalloutKind } from '../docs/extensions';
import type { HighlightColor, ImageSide, PageFont, WordSize } from '../docs/formatting';

export type { CalloutKind, HighlightColor, ImageSide, PageFont, WordSize };

export const CALLOUT_NAMES: Record<CalloutKind, string> = {
	note: 'Note',
	tip: 'Tip',
	important: 'Important',
	warning: 'Warning',
	caution: 'Caution'
};
export const CALLOUT_KINDS = Object.keys(CALLOUT_NAMES) as CalloutKind[];

/** The highlights, as styles/tokens.css colors them. */
export const HIGHLIGHT_HEX: Record<HighlightColor, string> = {
	yellow: '#fff176',
	green: '#a5e8a0',
	blue: '#a6d4fa',
	pink: '#f8bbd9',
	red: '#ffaba6',
	orange: '#ffcc80',
	purple: '#d4bbf7',
	gray: '#d9d9d9'
};
export const HIGHLIGHT_COLORS = Object.keys(HIGHLIGHT_HEX) as HighlightColor[];

/** What each font is where the reader's own fonts are all there are. */
export const FONT_KIND: Record<PageFont, 'serif' | 'sans' | 'mono'> = {
	inter: 'sans',
	nunito: 'sans',
	'source-serif': 'serif',
	'jetbrains-mono': 'mono',
	'system-sans': 'sans',
	'system-serif': 'serif',
	'system-mono': 'mono'
};
export const PAGE_FONTS = Object.keys(FONT_KIND) as PageFont[];

/** How much bigger or smaller sized words are than those around them. */
export const SIZE_SCALE: Record<WordSize, number> = { small: 0.85, large: 1.3, huge: 1.7 };
export const WORD_SIZES = Object.keys(SIZE_SCALE) as WordSize[];

export const IMAGE_SIDES: ImageSide[] = ['left', 'center', 'right'];

/** An image's size: a whole percent from 10 to 100 of the text's width, or null. */
export function imageSize(v: unknown): number | null {
	return typeof v === 'number' && Number.isInteger(v) && v >= 10 && v <= 100 ? v : null;
}
