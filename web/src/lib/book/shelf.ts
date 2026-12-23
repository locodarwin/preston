// How a library is laid out on its first page: each series with its books in
// order, then the books in none, then the scripts and essays, which show as a
// list since they have no covers. Pure, so it is tested without a replica.
import type { Project, ProjectStatus, ProjectType, Series } from '../sync/entities';
import { PALETTE, type PaletteColor } from '../theme/palette';

/** The types listed by title rather than shown as books, unless they are in a series. */
const WITHOUT_COVERS: ReadonlySet<ProjectType> = new Set([
	'essay',
	'screenplay',
	'stage_play',
	'comic'
]);

export interface Shelf {
	series: { series: Series; projects: Project[] }[];
	standalone: Project[];
	scripts: Project[];
}

/**
 * Books in a series by their number, as numbers ("2.5" between "2" and
 * "3"); one with no number goes last, in the library's order.
 */
export function inSeriesOrder(projects: Project[]): Project[] {
	const number = (p: Project) => {
		const n = Number.parseFloat(p.seriesNumber);
		return Number.isFinite(n) ? n : Infinity;
	};
	return [...projects].sort((a, b) => {
		const [x, y] = [number(a), number(b)];
		return x === y ? 0 : x - y;
	});
}

/** Lays out projects, given in the library's order. A series with none in it shows too. */
export function shelve(projects: Project[], series: Series[]): Shelf {
	const known = new Set(series.map((s) => s.id));
	const alone = projects.filter((p) => !p.seriesId || !known.has(p.seriesId));
	return {
		series: series.map((s) => ({
			series: s,
			projects: inSeriesOrder(projects.filter((p) => p.seriesId === s.id))
		})),
		standalone: alone.filter((p) => !WITHOUT_COVERS.has(p.type)),
		scripts: alone.filter((p) => WITHOUT_COVERS.has(p.type))
	};
}

/** A color by name, or blue for one this version doesn't know. */
export const coverColor = (name: string): PaletteColor =>
	(PALETTE as readonly string[]).includes(name) ? (name as PaletteColor) : 'blue';

// Neighbors on a shelf look apart when their colors come in this order.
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

/** The color a new project starts with: the next of the turns least used so far. */
export function nextColor(used: string[]): PaletteColor {
	const count = (c: PaletteColor) => used.filter((u) => u === c).length;
	return TURNS.reduce((best, c) => (count(c) < count(best) ? c : best));
}

/** The palette color a status has, or null for the plain gray of one not begun. */
export const STATUS_COLORS: Record<ProjectStatus, PaletteColor | null> = {
	idea: null,
	planning: null,
	drafting: 'blue',
	revising: 'amber',
	finished: 'green',
	published: 'green'
};

/** "1 book", "3 books"; "projects" when some of them are not books. */
export function countLabel(projects: Project[]): string {
	const noun = projects.some((p) => WITHOUT_COVERS.has(p.type)) ? 'project' : 'book';
	return `${projects.length} ${noun}${projects.length === 1 ? '' : 's'}`;
}
