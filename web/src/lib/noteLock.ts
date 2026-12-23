// Locked notes, as the server has them (server/internal/syncer/locks.go):
// a note is locked against accidents while it names who locked it. Nobody
// changes its title, text, font, place or files, deletes it, or comments on
// it until it is unlocked; anyone who may edit it may lock or unlock it. A
// note may still be made under it, but a note with a locked note
// anywhere under it is not moved or deleted. Small: the note view and the
// tree load it.
import { shownName } from './noteName';
import type { Note } from './sync/entities';

/** What the server refuses a change to a locked note with, everywhere. */
export const LOCKED_MESSAGE = 'This note is locked. Unlock it to change it.';

/** The code of that refusal, in a push's results and a REST error. */
export const LOCKED_CODE = 'note_locked';

export const isLocked = (note: Pick<Note, 'lockedBy'> | null | undefined): boolean =>
	!!note?.lockedBy;

/** The first locked note under a note, at any depth, among those not in the trash. */
export function lockedUnder(notes: Note[], id: string): Note | null {
	const kids = new Map<string, Note[]>();
	for (const p of notes) {
		if (p.deletedAt || !p.parentId) continue;
		const list = kids.get(p.parentId);
		if (list) list.push(p);
		else kids.set(p.parentId, [p]);
	}
	const seen = new Set<string>([id]);
	const queue = [...(kids.get(id) ?? [])];
	while (queue.length) {
		const p = queue.shift()!;
		if (seen.has(p.id)) continue;
		seen.add(p.id);
		if (p.lockedBy) return p;
		queue.push(...(kids.get(p.id) ?? []));
	}
	return null;
}

/** What may not be done to a locked note, in the words its reason uses. */
export type LockedAction = 'rename' | 'move' | 'delete';

/**
 * Why a note cannot be renamed, moved or deleted for a lock, or null if it
 * can: its own lock, or for a move or delete, one on a note under it.
 */
export function lockReason(notes: Note[], id: string, action: LockedAction): string | null {
	const note = notes.find((p) => p.id === id);
	if (isLocked(note)) return `This note is locked. Unlock it to ${action} it.`;
	if (action === 'rename') return null;
	const under = lockedUnder(notes, id);
	if (!under) return null;
	return `The note "${shownName(under)}" under this one is locked. Unlock it to ${action} this one.`;
}
