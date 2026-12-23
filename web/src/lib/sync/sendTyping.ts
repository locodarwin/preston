// What was just typed waits half a second before it is saved, and a moment more
// before it is sent. Whatever the server is asked about a text (its history)
// would lack it, so it is sent first.
import { engine } from './engine.svelte';
import { saveTyping } from './openBooks.svelte';

/** How long a history waits for what was typed to go: a large import before it can take minutes. */
export const HISTORY_WAIT = 4000;

/**
 * Sends everything typed so far. It is over when the server has it, or, with no
 * connection, when that could not be done, or once `within` milliseconds are up:
 * what was typed is kept, and goes, either way.
 */
export async function sendTyping(within?: number): Promise<void> {
	saveTyping();
	const sent = engine.flush();
	if (within === undefined) return sent;
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([sent, new Promise<void>((done) => (timer = setTimeout(done, within)))]);
	clearTimeout(timer);
}
