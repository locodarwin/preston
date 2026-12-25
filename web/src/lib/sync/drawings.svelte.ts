// Drawings in notes: making one, and changing its shapes. Loaded only with a drawing. The
// editor (lib/drawing) says what changes; here it goes into the rows, all of one action in
// one write, so two people editing different shapes keep both.
import {
	readBox,
	restyled,
	withRightColors,
	type DrawingStarter,
	type Edit,
	type Shape,
	type StyleChange
} from '../drawing';
import type { Notice } from '../drawing/open';
import { columnsOf, shapeOf, valuesOf } from '../drawingRows';
import { uuid } from '../uuid';
import { makeNote } from './blankNotes';
import { rightNow } from './deviceClock';
import { engine, type EditOptions } from './engine.svelte';
import type { Entity, Values } from './entities';
import { keyBetween } from './sortkey';

/** A drawing's shapes as they are on this device, those that hold others too. */
export function shapesOf(ws: string, noteId: string, drawingId: string): Shape[] {
	const r = engine.replica(ws);
	if (!r) return [];
	return r.drawingRows(noteId, drawingId).map((row) => shapeOf(row.id, row.values));
}

/** A starter's shapes with IDs and an order of their own. */
function shapesFrom(starter: DrawingStarter): Shape[] {
	const ids = new Map(starter.shapes.map((s) => [s.key, uuid()]));
	const idOf = (key?: string) => (key ? (ids.get(key) ?? null) : null);
	let key: string | null = null;
	const shape = (s: DrawingStarter['shapes'][number]): Shape => ({
		id: ids.get(s.key)!,
		kind: s.kind,
		box: readBox(s.box),
		points: null,
		text: s.text ?? '',
		style: s.style ?? {},
		fromId: idOf(s.from),
		toId: idOf(s.to),
		imageId: null,
		sortKey: (key = keyBetween(key, null))
	});
	// Lines go under the shapes they join.
	const isLine = (s: DrawingStarter['shapes'][number]) => !!s.from || !!s.to;
	return [...starter.shapes.filter(isLine), ...starter.shapes.filter((s) => !isLine(s))].map(shape);
}

/** How a drawing starts: as one of the starters, or with shapes made already, as from a file. */
export type NewDrawing = DrawingStarter | { name: string; made: Shape[]; notice?: Notice };

/** What there is to say of the drawings just made from files, for the editor to say as it opens. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: read once, as the editor opens
export const opened = new Map<string, Notice>();

/** A new drawing on a note, with a starter's shapes or ones already made; its ID. */
export async function makeDrawing(
	ws: string,
	noteId: string,
	me: string,
	start: NewDrawing
): Promise<string> {
	const id = uuid();
	const shapes = 'made' in start ? start.made : shapesFrom(start);
	const rows: { entity: Entity; id: string; values: Values }[] = [
		{
			entity: 'note_drawing',
			id,
			values: { note_id: noteId, name: start.name, grid: true, snap: true, made_by: me }
		}
	];
	// Written after the shapes they name, which are there first then.
	const joins = (s: Shape) => !!s.fromId || !!s.toId;
	for (const s of [...shapes.filter((x) => !joins(x)), ...shapes.filter(joins)])
		rows.push({ entity: 'drawing_shape', id: s.id, values: valuesOf(s, noteId, id) });
	makeNote(noteId);
	await engine.insert(ws, rows);
	if ('notice' in start && start.notice) opened.set(id, start.notice);
	return id;
}

/** Makes changes to a drawing's shapes, in one write. */
export function writeShapes(
	ws: string,
	noteId: string,
	drawingId: string,
	edits: Edit[]
): Promise<void> {
	const set = (id: string, values: Values, from?: string) =>
		void engine.mutate(ws, 'drawing_shape', id, values, {
			undoable: false,
			from: from === undefined ? undefined : { text: from }
		});
	const styleNow = (id: string) => {
		const style = engine.replica(ws)?.get('drawing_shape', id)?.values.style;
		return style && typeof style === 'object' && !Array.isArray(style)
			? withRightColors(style)
			: {};
	};
	return engine.together(
		ws,
		() => {
			for (const e of edits) {
				// One undone and done again is there, deleted: it comes back as it was.
				if (e.shape) set(e.id, { ...valuesOf(e.shape, noteId, drawingId), deleted_at: null });
				else if (e.set) {
					const { style, ...rest } = e.set;
					const values = columnsOf(rest);
					// Of its style only what changed: the rest may be someone else's, or a newer app's.
					if (style) values.style = restyled(styleNow(e.id), style as StyleChange);
					set(e.id, values, e.from);
				} else set(e.id, { deleted_at: e.gone ? rightNow() : null });
			}
		},
		{ undoable: false }
	);
}

export function renameDrawing(ws: string, id: string, name: string, opts?: EditOptions) {
	return engine.mutate(ws, 'note_drawing', id, { name: name.trim().slice(0, 200) }, opts);
}

export function setDrawingOption(ws: string, id: string, option: 'grid' | 'snap', on: boolean) {
	return engine.mutate(ws, 'note_drawing', id, { [option]: on });
}
