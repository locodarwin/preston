// Notes that are open and not made yet: a quick note, or a day nobody has written in.
// They are made by the first thing that is put in them or on them. The engine asks
// before every edit, so nothing that can be done to a note has to think of it.

/** What makes each of them. A field that a note starts with is here too, by its own ID. */
const unmade = new Map<string, () => void>();

/**
 * Says that a note open here is made only once there is something in it. Returns how
 * to say it no longer is. `fields` are the IDs of those it starts with.
 */
export function notMadeYet(noteId: string, make: () => void, fields: string[] = []): () => void {
	const ids = [noteId, ...fields];
	const once = () => {
		over();
		make();
	};
	const over = () => {
		for (const id of ids) if (unmade.get(id) === once) unmade.delete(id);
	};
	for (const id of ids) unmade.set(id, once);
	return over;
}

export const isUnmade = (noteId: string): boolean => unmade.has(noteId);

/** Makes a note that is about to have something, if it isn't there yet. It is there when this returns. */
export function makeNote(noteId: string) {
	unmade.get(noteId)?.();
}

/** Makes the note that an edit is of, or that what it edits is on or under. True if it did. */
export function makeFirst(id: string, fields: Record<string, unknown>): boolean {
	if (!unmade.size) return false;
	const of = [id, fields.note_id, fields.parent_id].filter(
		(one): one is string => typeof one === 'string' && isUnmade(one)
	);
	for (const one of of) makeNote(one);
	return of.length > 0;
}
