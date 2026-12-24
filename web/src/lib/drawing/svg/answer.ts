// What the worker does (worker.ts): opens an SVG file as shapes, or writes one anew.
import { measurer } from '../measure';
import { cleanSvg } from './clean';
import { openSvg, whyNot, type Opened } from './read';

/** `open` gets a file, as one can be too large to be handed over as text; `clean` a picture. */
export interface Ask {
	do: 'open' | 'clean';
	file: Blob;
}
export type Answer = { opened: Opened } | { clean: string } | { wrong: string };
/** Said once it can be asked: only what it does is timed, not how long it takes to load. */
export const READY = 'ready';

export async function answer({ do: what, file }: Ask): Promise<Answer> {
	try {
		const text = await file.text();
		if (what === 'clean') return { clean: cleanSvg(text) };
		// The shapes are given IDs and keys of the drawing's own in the page.
		let n = 0;
		const opened = openSvg(text, {
			newId: () => `new:${++n}`,
			keyBetween: () => '',
			measure: measurer('sans-serif')
		});
		return { opened };
	} catch (err) {
		return { wrong: whyNot(err) };
	}
}
