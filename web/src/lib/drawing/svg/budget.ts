// What may be spent on one file, all that is in it together: the pictures that are SVG files
// themselves too. It counts work, not elements, since a small file can ask for the same large
// thing again and again.
import { SvgError } from './xml';

export const TOO_LARGE = 'This SVG is too large to open here.';

/** An element that is looked at costs this much, and a point of an outline or 20 letters 1. */
export const ELEMENT = 20;

export class Budget {
	/** Whether it is spent. Then nothing more is done with the file. */
	isOver = false;
	#work = 1_000_000;
	#tries = 5_000_000;
	#letters = 30_000_000;
	#paint = MAX_PAINT;

	#check(left: number) {
		this.isOver ||= left < 0;
		if (this.isOver) throw new SvgError(TOO_LARGE);
	}

	/** Looking at something, each time it is used. */
	work(n: number) {
		this.#work -= n;
		this.#check(this.#work);
	}
	/** Trying a rule of the styles on an element. */
	tries(n: number) {
		this.#tries -= n;
		this.#check(this.#tries);
	}
	/** Letters that are written. */
	letters(n: number) {
		this.#letters -= n;
		this.#check(this.#letters);
	}
	/** What a browser has to draw, each time something is used. */
	paint(n: number) {
		this.#paint -= n;
		this.#check(this.#paint);
	}
}

/** A plain element costs 1 to draw. */
export const MAX_PAINT = 100_000;
/** What is worked out for each pixel it covers, for a million of them. */
export const COSTS = {
	step: 60,
	/** For each layer of the noise. */
	turbulence: 800,
	mask: 60,
	clip: 20,
	pattern: 40,
	opacity: 20,
	blend: 40
};
/** A dashed line costs 1 for this many dashes. */
export const DASHES = 50;
