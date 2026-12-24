// Notes with nothing in them. A quick note is not made until there is something to
// keep, and one emptied again leaves nothing behind. Small: it loads neither Yjs nor
// the editor, only looks at what they made.
import { rightNow } from './deviceClock';
import type { Doc, XmlFragment } from 'yjs';
import { arriving } from '../docs/arriving.svelte';
import { engine } from './engine.svelte';
import { FRAGMENT } from './liveBody';
import { waiting } from './waiting.svelte';

export { isUnmade, makeNote, notMadeYet } from './unmade';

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
 * What a text says and how, but for its empty lines: the editor puts one under a heading, and
 * they are nothing that anyone wrote.
 */
export function saidIn(text: XmlFragment): string {
	return text
		.toArray()
		.filter((p) => !('nodeName' in p) || p.nodeName !== 'paragraph' || !holdsNothing(p))
		.map(String)
		.join('');
}

/**
 * Whether a note has nothing but its text, as far as this device knows: no title or
 * other name, no picture or lock, nothing on it or on its way, and no note under it. Its
 * tags are not looked at: they are about what is in it. For many notes at once, give what
 * parentsIn found.
 */
export function hasOnlyText(ws: string, noteId: string, parents?: Set<string>): boolean {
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
		!(parents ?? parentsIn(ws, note.subnotebookId)).has(noteId)
	);
}

/** The notes of a subnotebook, or of Unfiled, that have another under them, one in the trash too. */
export function parentsIn(ws: string, subnotebookId: string | null): Set<string> {
	const parents = new Set<string>();
	for (const n of engine.replica(ws)?.everyNote(subnotebookId) ?? [])
		if (n.parentId) parents.add(n.parentId);
	return parents;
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
