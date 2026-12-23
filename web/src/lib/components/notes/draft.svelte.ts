// Text in a field that is saved as it is typed: every half second, and at once when the
// field is left or goes, or the app does. It follows a change from another device while
// nobody is typing here.
import { engine } from '../../sync/engine.svelte';
import { openText, Steady } from '../../sync/openTexts';

export class Draft {
	text = $state('');
	#saved = '';
	readonly #saving = new Steady(() => this.#store());
	#save: (text: string) => void;
	#closed: (() => void) | undefined;

	constructor(save: (text: string) => void) {
		this.#save = save;
	}

	/**
	 * What is stored now. Anything typed and not saved yet stays, and so does a space at
	 * the end of what is: it is stored without, and the next word may be on its way.
	 */
	follow(stored: string) {
		if (!this.#saving.waits && stored.trim() !== this.text.trim()) this.text = stored;
		this.#saved = stored;
	}

	typed(text: string) {
		this.text = text;
		this.#closed ??= openText(this.#saving);
		this.#saving.typed();
	}

	/** Saves what waits now. */
	flush() {
		this.#saving.save();
	}

	/** The field is left. */
	left() {
		this.flush();
		engine.typed();
	}

	#store() {
		this.#closed?.();
		this.#closed = undefined;
		if (this.text === this.#saved) return;
		this.#saved = this.text;
		this.#save(this.text);
	}
}
