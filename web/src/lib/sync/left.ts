// Sends what other windows made and did not get to send before they closed.
import { local, type Pending } from './db';
import { follow } from './follow';
import * as journal from './journal';

/**
 * How long the edits of another window may wait, in milliseconds: longer than typing waits
 * for a pause (TYPED_LATEST, engine.svelte.ts). If that window said that it closes, at
 * most the other.
 */
const LEFT_AFTER = 8000;
const LEFT_SOON = 400;

/** What the engine does for it. */
interface Engine {
	/** Whether an edit is to be sent from here. */
	goes: (p: Pending) => boolean;
	/** What another window has in the journal, or all of them. */
	journalOf: (by?: string) => journal.Entry[];
	/** Makes them this window's own. */
	take: (entries: journal.Entry[]) => void;
	/** Sends what waits in the outbox. */
	send: () => Promise<void>;
}

/**
 * Watches until the function returned is called. A window says so as it closes. One that
 * crashed can't: its edits in the outbox go once they have waited longer than any window
 * that is there would let them. What is only in the journal is still in its maker's hands,
 * and is taken over once that has let go of it, or its lock is free. Without locks (plain
 * HTTP) nothing tells a window that crashed from a slow one: then the next window that
 * opens has it.
 */
export function watchLeft({ goes, journalOf, take, send }: Engine): () => void {
	const stopped = new AbortController();
	const { signal } = stopped;
	let oldest: number | undefined;
	let late: ReturnType<typeof setTimeout> | undefined;
	const stop = follow(
		async () => local.outbox.orderBy('n').filter(goes).first(),
		(first) => {
			if (first?.n === oldest) return;
			oldest = first?.n;
			clearTimeout(late);
			if (first) late = setTimeout(() => void send(), LEFT_AFTER);
		},
		(err) => console.warn('Preston: what other windows left is not followed:', err)
	);

	let soon: ReturnType<typeof setTimeout> | undefined;
	const takeSoon = () => {
		// Not all windows at once: the first has it, and the others find nothing.
		soon ??= setTimeout(() => {
			soon = undefined;
			take(journalOf(''));
			void send();
		}, LEFT_SOON * Math.random());
	};
	const asked = new Set<string>();
	const ask = (by: string) => {
		if (!navigator.locks || asked.has(by)) return;
		asked.add(by);
		setTimeout(async () => {
			const keys = new Set(signal.aborted ? [] : journalOf(by).map((e) => e.key));
			const free = () => take(journalOf(by).filter((e) => keys.has(e.key)));
			if (keys.size)
				await navigator.locks.request(journal.lockOf(by), { signal }, free).catch(() => {});
			asked.delete(by);
			if (!signal.aborted) look();
		}, LEFT_AFTER);
	};
	const see = ({ by }: journal.Entry) => {
		if (by === '') takeSoon();
		else if (by) ask(by);
	};
	const look = () => journalOf().forEach(see);
	const heard = ({ key, newValue }: StorageEvent) => {
		if (!newValue) return;
		if (key === journal.LEFT) takeSoon();
		else journal.heard(key, newValue).forEach(see);
	};
	window.addEventListener('storage', heard, { signal });
	look();
	return () => {
		stop();
		stopped.abort();
		clearTimeout(late);
		clearTimeout(soon);
	};
}
