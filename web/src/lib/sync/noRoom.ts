// Says at once that this device can't keep what someone writes, while they can still do
// something about it. What can't be kept stays in the page and is tried again: edits by
// the engine, comments by commentDrafts.ts, and what was typed as a note changed by keepTyping.
import { toasts } from '../toasts.svelte';

const WORDS = {
	/** It goes to the server, and nowhere else. */
	sent: 'This device can’t keep what you write. It may be out of room. While you are connected, your words go straight to the server. Free up some space on this device.',
	lost: 'What you write is not being saved. This device may be out of room, and the server can’t take it now. Keep this page open, copy your last words to somewhere safe, and free up some space.',
	comment:
		'The comment you are writing is not being kept. This device may be out of room. Post it, or copy it to somewhere safe, before you close this page.',
	typed:
		'The last words you typed in a note could not be put in Recovered text. This device may be out of room. Keep this page open and free up some space.'
};

const told = new Map<string, { what: keyof typeof WORDS; id: number }>();

/** Asks before the page closes. Only while words are nowhere else: it slows going back to the page. */
const ask = (e: BeforeUnloadEvent) => e.preventDefault();

/**
 * Says how it is with what someone writes in one kind of place, or, with nothing, that it
 * is kept again. The same is not said twice, so a message that was closed stays closed.
 */
export function sayNoRoom(of: 'edits' | 'comment' | 'typing', what: keyof typeof WORDS | null) {
	const before = told.get(of);
	if (before?.what === (what ?? undefined)) return;
	if (before) toasts.dismiss(before.id);
	told.delete(of);
	if (what) {
		const id = toasts.show(WORDS[what], { tone: 'error', sticky: true, closable: true });
		told.set(of, { what, id });
	}
	if ([...told.values()].some((t) => t.what !== 'sent'))
		window.addEventListener('beforeunload', ask);
	else window.removeEventListener('beforeunload', ask);
}
