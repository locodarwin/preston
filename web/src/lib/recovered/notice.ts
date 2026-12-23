// Says that text was kept, once it has been read, with the way to it.
import { toasts } from '../toasts.svelte';
import { readFresh } from './read';
import { toRecovered } from './show';

let shown: number | undefined;

/** `after` says what happened to the edits: "Your changes could not be saved. …" */
export async function sayRecovered(user: string, after: string, what = 'What you wrote is') {
	const kept = await readFresh(user).catch((err) => {
		console.warn('Preston: recovered text waits for the list to read it:', err);
		return 1;
	});
	// Typing that only took words out has none to keep.
	if (!kept) return toasts.error(after);
	if (shown !== undefined) toasts.dismiss(shown);
	shown = toasts.show(`${after} ${what} kept in Recovered text.`, {
		tone: 'error',
		sticky: true,
		closable: true,
		action: toRecovered
	});
}
