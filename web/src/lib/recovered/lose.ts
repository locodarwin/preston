// Words of this person's that lost their place on a note while
// two devices' edits met: they go to Recovered text, and a message says so
// once, however many there were.
import { engine } from '../sync/engine.svelte';
import { toasts } from '../toasts.svelte';
import { keepWords } from './keep';

export interface LostWords {
	ws: string;
	/** The note they were written on. */
	note: string;
	/** Names the words, the same on every device (sync/lost.ts). */
	key: string;
	text: string;
	why: 'text-removed' | 'note-removed';
}

const WHY = {
	'text-removed': 'The paragraph it was in was deleted on another device.',
	'note-removed': 'The note it was in is in the trash.'
};

let lost: LostWords[] = [];
let losing: ReturnType<typeof setTimeout> | undefined;

/** Keeps them, a moment later, with any others that come. */
export function loseWords(...words: LostWords[]) {
	const { user } = engine;
	if (!user || !words.length) return;
	lost.push(...words);
	losing ??= setTimeout(async () => {
		losing = undefined;
		const all = lost;
		lost = [];
		try {
			for (const { ws, note, key, text, why } of all)
				await keepWords(user, ws, note, { id: key, text, why: WHY[why] }, engine.replica(ws));
			const { sayRecovered } = await import('./notice');
			await sayRecovered(user, 'Some of your words lost their place.');
		} catch (err) {
			console.warn('Preston: lost words could not be kept:', err);
			toasts.show(`Some of your words lost their place: ${all.map((x) => x.text).join(' ')}`, {
				tone: 'error',
				sticky: true,
				closable: true
			});
		}
	}, 200);
}
