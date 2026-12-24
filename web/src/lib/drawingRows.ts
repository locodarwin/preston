// A drawing's rows, note_drawing and drawing_shape (server/internal/syncer/entities.go), as
// the drawing editor's shapes (drawing/), and back.
import { readBox, readPoints, readStyle, SHAPE_KINDS, type Shape, type ShapeKind } from './drawing';
import type { Fields } from './drawing';
import type { Values } from './sync/entities';

export const MAX_DRAWINGS = 50;

/** A shape from its row's values. One of a kind that only a newer app knows shows as a box. */
export function shapeOf(id: string, v: Record<string, unknown>): Shape {
	const kind = SHAPE_KINDS.includes(v.kind as ShapeKind) ? (v.kind as ShapeKind) : 'rect';
	return {
		id,
		kind,
		box: readBox(v.box),
		points: readPoints(v.points, kind),
		text: typeof v.text === 'string' ? v.text : '',
		style: readStyle(v.style),
		fromId: (v.from_id as string | null) || null,
		toId: (v.to_id as string | null) || null,
		imageId: (v.image_id as string | null) || null,
		sortKey: String(v.sort_key ?? '')
	};
}

export interface Drawing {
	name: string;
	grid: boolean;
	snap: boolean;
}
export const drawingOf = (v: Record<string, unknown> | undefined): Drawing => ({
	name: typeof v?.name === 'string' ? v.name : '',
	grid: v?.grid !== false,
	snap: v?.snap !== false
});

const round = (n: number, to = 10) => Math.round(n * to) / to + 0;
const box = (b: Shape['box']) => ({ x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) });
const points = (p: Shape['points']) => p && p.map((q) => q.map((n) => round(n, 100)));

/** A whole new shape as its row's values. */
export const valuesOf = (s: Shape, noteId: string, drawingId: string): Values => ({
	note_id: noteId,
	drawing_id: drawingId,
	kind: s.kind,
	box: box(s.box),
	points: points(s.points),
	text: s.text,
	style: { ...s.style },
	from_id: s.fromId,
	to_id: s.toId,
	image_id: s.imageId,
	sort_key: s.sortKey
});

/** The fields that a change sets, as a row's. Its style is for whoever knows the whole of it. */
export function columnsOf(f: Omit<Fields, 'style'>): Values {
	const out: Values = {};
	if (f.box) out.box = box(f.box);
	if (f.points !== undefined) out.points = points(f.points);
	if (f.text !== undefined) out.text = f.text;
	if (f.fromId !== undefined) out.from_id = f.fromId;
	if (f.toId !== undefined) out.to_id = f.toId;
	if (f.imageId !== undefined) out.image_id = f.imageId;
	if (f.sortKey !== undefined) out.sort_key = f.sortKey;
	return out;
}
