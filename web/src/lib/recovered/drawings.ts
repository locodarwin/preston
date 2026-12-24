// A drawing as Recovered text keeps it: a picture of it, as an SVG file of its own, and
// the words in it.
import type { Row } from '../sync/replica.svelte';
import type { RecoveredFile } from './store';

export type DrawnRow = Pick<Row, 'id' | 'values'>;

/** What a drawing's shapes say, from the top left on, as it is read. */
export function wordsOf(shapes: DrawnRow[]): string {
	const at = (r: DrawnRow, side: 'x' | 'y') =>
		Number((r.values.box as Record<string, unknown> | null)?.[side]) || 0;
	return [...shapes]
		.sort((a, b) => at(a, 'y') - at(b, 'y') || at(a, 'x') - at(b, 'x'))
		.map((r) => (typeof r.values.text === 'string' ? r.values.text : ''))
		.filter((words) => words.trim())
		.join('\n');
}

/**
 * The picture of these shapes, but for those of which no more is known than what was
 * changed. Undefined when they can't be drawn: the words are kept then.
 * It rejects when the app's own code for it can't be had now, and is to be tried again.
 */
export async function pictureFile(
	ws: string,
	shapes: DrawnRow[],
	name: string
): Promise<RecoveredFile | undefined> {
	const known = shapes.filter((r) => r.values.kind);
	if (!known.length) return undefined;
	const [{ pictureOf }, { shapeOf }] = await Promise.all([
		import('../drawingPaint'),
		import('../drawingRows')
	]);
	try {
		const all = known
			.map((r) => shapeOf(r.id, r.values))
			.sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
		const bytes = await pictureOf(ws, all, name);
		return { name: `${name || 'Drawing'}.svg`, mime: 'image/svg+xml', bytes };
	} catch (err) {
		console.warn('Preston: a drawing is kept without its picture:', err);
		return undefined;
	}
}
