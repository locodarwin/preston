// Puts a link on a note's name where it stands in another note's text. It changes only
// that place, in the live document, so what others write there meanwhile stays. Loaded
// only for that: it brings the editor's code.
import { Transform } from '@tiptap/pm/transform';
import { ApiError } from '../api/client';
import { editText } from '../components/history/putBack';
import { noteSchema } from '../components/history/read';
import { linesOf } from '../docs/wordsAt';
import { isLocked, LOCKED_MESSAGE } from '../noteLock';
import { noteHref } from '../notes';
import { mayEdit } from '../subnotebookRole';
import { engine } from '../sync/engine.svelte';
import { namesToFind, placesIn, saidAt, type ShownPlace } from './unlinked';

export const MOVED_ON = 'This text has changed since. Try again.';

/**
 * Links the names of a note in another's text: the ones at these places among all there
 * are, of which there were so many. Where the words around one are not those it was shown
 * with, nothing is linked. Returns how many now are, and what takes exactly that back.
 */
export async function linkNames(
	ws: string,
	inNote: string,
	toNote: string,
	which: ShownPlace[],
	count: number
): Promise<{ linked: number; undo: () => Promise<boolean> } | null> {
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
		const lines = linesOf(tr.doc);
		const places = placesIn(lines, names);
		if (
			places.length !== count ||
			which.some(({ nth, said }) => !places[nth] || saidAt(lines, places[nth]) !== said)
		)
			throw new ApiError('changed', MOVED_ON, 0);
		for (const { line, from, to: end } of which.map(({ nth }) => places[nth])) {
			const { at } = lines[line];
			const [start, stop] = [at[from], at[end - 1] + 1];
			tr.addMark(start, stop, link);
			if (tr.doc.rangeHasMark(start, stop, link)) linked++;
		}
		write([...tr.doc.children]);
	});
	return undo && { linked, undo };
}
