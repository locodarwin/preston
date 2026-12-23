// A move to one's own Unfiled out of a subnotebook that others see takes the notes from
// them, so it is asked about before it is done.
import { othersSee } from '../../subnotebookRole';
import type { Note } from '../../sync/entities';

/** Whether a move takes any of these notes from someone else. */
export const leavesOthers = (ws: string, notes: Note[], to: string | null): boolean =>
	to === null && notes.some((p) => p.subnotebookId !== null && othersSee(ws, p.subnotebookId));
