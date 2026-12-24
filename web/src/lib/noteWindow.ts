// A window of the desktop app that is for one note: it shows the note without the sidebar,
// the list and the place around it. Gone somewhere else in Preston, by a key or a link, it
// has all of those again, as the way back.
import { page } from '$app/state';
import { isNoteWindow } from './desktop';

/** Whether this window shows a note by itself now. */
export const noteByItself = (): boolean =>
	isNoteWindow() && (page.url.searchParams.has('note') || page.url.searchParams.has('day'));
