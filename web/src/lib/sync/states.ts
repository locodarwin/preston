// The states the sync engine is in, each in one variable: what they are, and what leads
// from one to the next. The engine says what happened and does what follows from it.

/** What came of the edits sent last: the server took them, or it answered and did not. */
export type Sent =
	| { is: 'taken' }
	/** So many times in a row, and the message that says so once there is one. */
	| { is: 'refused'; times: number; told?: number };
export const TAKEN: Sent = { is: 'taken' };
export const refusedAgain = (was: Sent): Sent & { is: 'refused' } =>
	was.is === 'refused' ? { ...was, times: was.times + 1 } : { is: 'refused', times: 1 };

/** Whether Recovered text has room for what is only in a copy here that is to go. */
export type Shelf = 'has room' | 'full' | 'was full';
/** What was to go there is there. The person hears that it is full once: not from 'was full'. */
export const fitted = (was: Shelf): Shelf => (was === 'full' ? 'was full' : was);

type Timer = ReturnType<typeof setTimeout>;
/**
 * Where the edits made here are: all in IndexedDB, or some not yet and tried again. Those
 * are in the journal meanwhile, or, with no room there either, in this page only.
 */
export type Stored =
	{ is: 'written' } | { is: 'in the journal' | 'on the page'; tries: number; timer?: Timer };
export const WRITTEN: Stored = { is: 'written' };
/**
 * A write failed. `isKept` says whether the journal took what it was given, and `waited`
 * whether anything was on the page only until then: nothing given says nothing of its room.
 */
export function notWritten(was: Stored, isKept: boolean, waited: boolean): Stored {
	const isOnPage = !isKept || (was.is === 'on the page' && !waited);
	const tried = was.is === 'written' ? { tries: 0 } : { tries: was.tries, timer: was.timer };
	return { is: isOnPage ? 'on the page' : 'in the journal', ...tried };
}

/** The socket to the server, from when it is asked for. There is none after it closes. */
export type Line = { is: 'opening' | 'open'; socket: WebSocket };
