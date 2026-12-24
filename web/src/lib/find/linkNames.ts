// Puts a link on a note's name where it stands in another note's text. It changes only
// that place, in the live document, so what others write there meanwhile stays. Loaded
// only for that: it brings the editor's code.
import type { Node as PMNode } from '@tiptap/pm/model';
import { Transform } from '@tiptap/pm/transform';
import { ApiError } from '../api/client';
import { editText } from '../components/history/putBack';
import { noteSchema } from '../components/history/read';
import { linesOf } from '../docs/wordsAt';
import { serverMarkdown } from '../docs/writeMarkdown';
import { isLocked, LOCKED_MESSAGE } from '../noteLock';
import { noteHref } from '../notes';
import { mayEdit } from '../subnotebookRole';
import { engine } from '../sync/engine.svelte';
import { linesApart, MOVED_ON, namesToFind, placesIn, saidAt, type ShownPlace } from './unlinked';

export const BY_HAND = 'It can only be linked in the note itself.';

/**
 * Links the names of a note in another's text, at these of the places they are. The text
 * is read as it was for showing them, from the Markdown that the server writes of the
 * document. One with other words around it than were shown is left, and so are all when
 * there are more or fewer than there were. Returns how many are links now, how many were
 * left, and what takes exactly that back. It throws when that would be none.
 */
export async function linkNames(
	ws: string,
	inNote: string,
	toNote: string,
	which: ShownPlace[]
): Promise<{ linked: number; left: number; undo: () => Promise<boolean> } | null> {
	const replica = engine.replica(ws);
	const [note, to] = [replica?.note(inNote), replica?.note(toNote)];
	if (!note || !to || !replica!.isLive(inNote) || !replica!.isLive(toNote))
		throw new ApiError('gone', 'This note is gone.', 0);
	if (isLocked(note)) throw new ApiError('note_locked', LOCKED_MESSAGE, 0);
	if (!mayEdit(ws, note.subnotebookId))
		throw new ApiError('forbidden', 'You can read this note, but not change it.', 0);
	const names = namesToFind(to);
	const link = noteSchema().marks.link.create({ href: noteHref(to) });
	let linked = 0;
	const undo = await editText(ws, inNote, false, (now, write) => {
		const tr = new Transform(noteSchema().topNodeType.create(null, now));
		const shown = saidIn(tr.doc, names);
		const good = which.filter((p) => p.count === shown.length && shown[p.nth] === p.said);
		if (!good.length) throw new ApiError('changed', MOVED_ON, 0);
		const lines = linesOf(tr.doc);
		const places = placesIn(lines, names);
		for (const { nth } of places.length === shown.length ? good : []) {
			const { line, from, to: end } = places[nth];
			const { at } = lines[line];
			tr.addMark(at[from], at[end - 1] + 1, link);
		}
		// Read again, it is these that are no longer named without a link, and no other.
		const done = new Set(good.map((p) => p.nth));
		const rest = shown.filter((_, nth) => !done.has(nth));
		if (saidIn(tr.doc, names).join('\n') !== rest.join('\n'))
			throw new ApiError('by_hand', BY_HAND, 0);
		linked = done.size;
		write([...tr.doc.children]);
	});
	return undo && { linked, left: which.length - linked, undo };
}

/** The places of some names in a document, by the words around each, as a list shows them. */
function saidIn(doc: PMNode, names: string[]): string[] {
	const lines = linesApart(serverMarkdown(doc.toJSON()));
	return placesIn(lines, names).map((p) => saidAt(lines, p));
}
