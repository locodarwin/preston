// The texts open in an editor in this window, and the fields that save a
// moment after the last key, for the rest of the app: saving what has been typed
// before something reads the rows or the page goes. Small, and loads neither Yjs
// nor the editor.

/** How long what is typed waits before it is saved, at most, in milliseconds. */
export const SAVE_EVERY = 500;

/**
 * Saves what is being typed, again and again for as long as it goes on: the time runs from
 * the first key that is not saved yet. A clock started anew at each key would save nothing
 * until someone paused, and a page that ended before that would take all of it along.
 */
export class Steady {
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		readonly run: () => void,
		readonly every = SAVE_EVERY
	) {}

	/** Whether something typed waits to be saved. */
	get waits() {
		return this.#timer !== undefined;
	}

	/** Something was typed. */
	typed() {
		this.#timer ??= setTimeout(() => this.save(), this.every);
	}

	/** Saves what waits at once, if anything does. */
	save() {
		if (!this.waits) return;
		this.stop();
		this.run();
	}

	/** What waits is saved some other way, or is not wanted. */
	stop() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}
}

interface OpenText {
	/** Saves what is typed and not saved yet, if anything is. `leaving` as the note or the person goes. */
	save: (leaving: boolean) => void;
	/** Saved when the field is left, and so only as the note or the person goes. */
	leaving?: boolean;
}

const open = new Set<OpenText>();

/** Says that a text or a field is open. Returns how to say it no longer is. */
export function openText(text: OpenText): () => void {
	open.add(text);
	return () => void open.delete(text);
}

/**
 * Puts what has been typed and not saved yet into the texts' rows. It is
 * done when it returns: call it before reading the rows, as an export does.
 * With `leaving`, fields still being written in are saved too.
 */
export function saveTyping(leaving = false) {
	for (const text of [...open]) if (leaving || !text.leaving) text.save(leaving);
}

// A page going away (a reload, a closed tab, a phone putting it aside) never gets
// to the next save. The desktop app says so too as it closes (main.rs).
if (typeof document !== 'undefined') {
	window.addEventListener('pagehide', () => saveTyping(true));
	document.addEventListener(
		'visibilitychange',
		() => document.visibilityState === 'hidden' && saveTyping(true)
	);
}
