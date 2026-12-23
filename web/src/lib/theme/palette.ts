// Label and subnotebook colors are stored by name. Each theme renders the name
// through its own --palette-<name> token, so colors stay legible everywhere.
export const PALETTE = [
	'red',
	'orange',
	'amber',
	'yellow',
	'lime',
	'green',
	'teal',
	'cyan',
	'blue',
	'indigo',
	'purple',
	'pink'
] as const;

export type PaletteColor = (typeof PALETTE)[number];

/**
 * The colors words in a note can be highlighted in, each --highlight-<name>:
 * fixed colors, the same in every theme, like a highlighter pen.
 */
export const HIGHLIGHTS = [
	'yellow',
	'green',
	'blue',
	'pink',
	'red',
	'orange',
	'purple',
	'gray'
] as const;
