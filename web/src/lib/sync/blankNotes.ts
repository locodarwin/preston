// Notes with nothing in them. A quick note is not made until there is something to
// keep, and one emptied again leaves nothing behind. Small: it loads neither Yjs nor
// the editor, only looks at what they made.
import { rightNow } from './deviceClock';
import type { Doc, XmlFragment } from 'yjs';
import { arriving } from '../docs/arriving.svelte';
import { engine } from './engine.svelte';
import { FRAGMENT } from './liveBody';
import { waiting } from './waiting.svelte';

/** What makes each note that is open and not made yet. */
const unmade = new Map<string, () => void>();

/**
 * Says that a note open here is made only once there is something in it: whoever
 * puts something there calls makeNote first. Returns how to say it no longer is.
 */
export function notMadeYet(noteId: string, make: () => void): () => void {
	unmade.set(noteId, make);
	return () => {
		if (unmade.get(noteId) === make) unmade.delete(noteId);
	};
}

export const isUnmade = (noteId: string): boolean => unmade.has(noteId);

/** Makes a note that is about to have something, if it isn't there yet. It is there when this returns. */
export function makeNote(noteId: string) {
	const make = unmade.get(noteId);
	unmade.delete(noteId);
	make?.();
}

/**
 * The parts of a text that say nothing by themselves: a paragraph, or a list with
 * nothing in it. Any other, such as an image, a line or a table, is something. The
 * server has the same (server/internal/syncer/blank.go).
 */
const BLANK = new Set([
	'paragraph',
	'heading',
	'bulletList',
	'orderedList',
	'taskList',
	'listItem',
	'taskItem',
	'blockquote',
	'noteStyle',
	'hardBreak'
]);

/** Whether a document has no word and no other thing in it. */
export function saysNothing(ydoc: Doc): boolean {
	return holdsNothing(ydoc.getXmlFragment(FRAGMENT));
}
function holdsNothing(part: XmlFragment): boolean {
	return part.toArray().every((child) => {
		if ('nodeName' in child) return BLANK.has(child.nodeName) && holdsNothing(child);
		if (!('toDelta' in child)) return false;
		return (child.toDelta() as { insert: unknown }[]).every(
			(d) => typeof d.insert === 'string' && !d.insert.trim()
		);
	});
}

/**
 * Whether a note has nothing but its text, as far as this device knows: no title or
 * other name, no picture or lock, nothing on it or on its way, and no note under it. Its
 * tags are not looked at: they are about what is in it.
 */
export function hasOnlyText(ws: string, noteId: string): boolean {
	const replica = engine.replica(ws);
	const note = replica?.note(noteId);
	if (!replica || !note) return true;
	return (
		!note.title.trim() &&
		!note.aliases.length &&
		!note.pictureId &&
		!note.lockedBy &&
		!arriving(noteId) &&
		!waiting.on(noteId) &&
		!replica
			.rowsOnNote(noteId)
			.some((r) => r.entity !== 'note_update' && r.values.deleted_at == null) &&
		!replica.everyNote(note.subnotebookId).some((p) => p.parentId === noteId)
	);
}

/**
 * Deletes a note there is nothing in. The server, which may have had something for it
 * from elsewhere, looks again, and keeps it then. No undo brings it back.
 */
export function letGoOfBlank(ws: string, noteId: string) {
	return engine.mutate(
		ws,
		'note',
		noteId,
		{ deleted_at: rightNow() },
		{ undoable: false, ifBlank: true }
	);
}
