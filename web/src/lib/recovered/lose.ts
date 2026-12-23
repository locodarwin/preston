// Words of this person's that lost their place in a scene or on a page while
// two devices' edits met: they go to Recovered text, and a message says so
// once, however many there were.
import { engine } from '../sync/engine.svelte';
import type { DocKind } from '../sync/liveBody';
import { toasts } from '../toasts.svelte';
import { keepWords } from './keep';

export interface LostWords {
	ws: string;
	kind: DocKind;
	/** The section or page they were written in. */
	id: string;
	/** Names the words, the same on every device (manuscript/lost.ts). */
	key: string;
	text: string;
	why: 'text-removed' | 'section-removed';
}

const WHY = {
	'text-removed': () => 'The paragraph it was in was deleted on another device.',
	'section-removed': (kind: DocKind) => `The ${kind} it was in is in the trash.`
};

let lost: LostWords[] = [];
let losing: ReturnType<typeof setTimeout> | undefined;

/** Keeps them, a moment later, with any others that come. */
export function loseWords(...words: LostWords[]) {
	const { user } = engine;
	if (!user || !words.length) return;
	lost.push(...words);
	clearTimeout(losing);
	losing = setTimeout(async () => {
		const all = lost;
		lost = [];
		try {
			for (const { ws, kind, id, key, text, why } of all)
				await keepWords(
					user,
					ws,
					{ kind, id },
					{ id: key, text, why: WHY[why](kind) },
					engine.replica(ws)
				);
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
