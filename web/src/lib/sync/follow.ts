// Follows what one of this device's databases says, in every tab.
import { liveQuery } from 'dexie';

/** How soon a reading that was cut off is made again, in milliseconds: twice as late each time. */
const AGAIN = 100;
const LONGEST = 30_000;

/**
 * Calls `next` with what a reading of a database gives, now and whenever that changes.
 * Returns how to stop. Dexie's own live query ends without a word when the database is
 * closed under it, as when a copy that can't be emptied is deleted whole (wipeLocal), and
 * hears of nothing after that. This one reads again.
 */
export function follow<T>(
	read: () => Promise<T>,
	next: (value: T) => void,
	error: (err: unknown) => void
): () => void {
	let stopped = false;
	let wait = AGAIN;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const begin = () => {
		const reading = () =>
			read().catch((err) => {
				const name = (err as Error | null)?.name;
				if (name === 'DatabaseClosedError' || name === 'AbortError') again();
				throw err;
			});
		return liveQuery(reading).subscribe({
			next: (value) => {
				clearTimeout(timer);
				wait = AGAIN;
				next(value);
			},
			error
		});
	};
	let now = begin();
	const again = () => {
		// One that was only overtaken by a newer reading is followed by what that gives.
		clearTimeout(timer);
		if (stopped) return;
		timer = setTimeout(() => {
			now.unsubscribe();
			now = begin();
		}, wait);
		wait = Math.min(LONGEST, wait * 2);
	};
	return () => {
		stopped = true;
		clearTimeout(timer);
		now.unsubscribe();
	};
}
