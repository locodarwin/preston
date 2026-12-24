// The IDs of someone's daily notes and of the subnotebook they are in. They are worked
// out from the notebook, the person and the day, so that two devices that are apart make
// one note for a day. The server has the same (server/internal/syncer/daily.go), and
// shared/id-vectors.json holds both to the same answers.
import { hashId } from '../hashid';

/** What the subnotebook is called until its owner renames it. */
export const DAILY_NAME = 'Daily notes';

/**
 * How many IDs there are for one day, or for the subnotebook. The first is taken unless
 * a row that has it can't be written in any more (usedUp.ts).
 */
export const TRIES = 9;

export const dayNoteId = (ws: string, user: string, day: string, attempt = 1): string =>
	hashId(`daily note\n${ws}\n${user}\n${day}\n${attempt}`);

export const dailySubnotebookId = (ws: string, user: string, attempt = 1): string =>
	hashId(`daily notes\n${ws}\n${user}\n${attempt}`);
