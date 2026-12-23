// The colors subnotebooks are told apart by.
import { PALETTE, type PaletteColor } from './theme/palette';

/** A color by name, or blue for one this version doesn't know. */
export const subnotebookColor = (name: string): PaletteColor =>
	(PALETTE as readonly string[]).includes(name) ? (name as PaletteColor) : 'blue';

// Neighbors in a list look apart when their colors come in this order.
const TURNS: PaletteColor[] = [
	'blue',
	'red',
	'green',
	'orange',
	'purple',
	'teal',
	'amber',
	'indigo',
	'pink',
	'lime',
	'cyan',
	'yellow'
];

/** The color a new subnotebook starts with: the next of the turns least used so far. */
export function nextColor(used: string[]): PaletteColor {
	const count = (c: PaletteColor) => used.filter((u) => u === c).length;
	return TURNS.reduce((best, c) => (count(c) < count(best) ? c : best));
}
