// Words of this person's that lost their place on a note while
// two devices' edits met: they go to Recovered text, and a message says so
// once, however many there were.
import { shownName } from '../noteName';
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
	why: 'text-removed' | 'note-removed' | 'shape-removed';
}

const WHY = {
	'text-removed':
		'The paragraph it was in was deleted, or moved out of the note, on another device.',
	'note-removed': 'The note it was in is in the trash.',
	'shape-removed': 'The shape it was in was deleted on another device.'
};

/** What the message begins with: of one note in the trash, that it is there. */
function whatHappened(all: LostWords[]): string {
	const [{ ws, note, why }] = all;
	const row = engine.replica(ws)?.note(note);
	return row && why === 'note-removed' && all.every((x) => x.note === note && x.why === why)
		? `"${shownName(row)}" was moved to the trash.`
		: 'Some of your words lost their place.';
}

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
			await sayRecovered(user, whatHappened(all));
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
