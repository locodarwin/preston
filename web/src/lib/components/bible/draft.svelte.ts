// Text in a field that is saved as it is typed: a moment after the last key,
// and at once when the field is left or goes, or the app does. It follows a change from
// another device while nobody is typing here.
import { openBook } from '../../sync/openBooks.svelte';

export class Draft {
	text = $state('');
	#saved = '';
	#timer: ReturnType<typeof setTimeout> | undefined;
	#save: (text: string) => void;
	#closed: (() => void) | undefined;

	constructor(save: (text: string) => void) {
		this.#save = save;
	}

	/** What is stored now. Anything typed and not saved yet stays. */
	follow(stored: string) {
		if (this.#timer === undefined) this.text = stored;
		this.#saved = stored;
	}

	typed(text: string) {
		this.text = text;
		clearTimeout(this.#timer);
		this.#closed ??= openBook({ save: () => this.flush() });
		this.#timer = setTimeout(() => this.flush(), 600);
	}

	flush() {
		if (this.#timer === undefined) return;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#closed?.();
		this.#closed = undefined;
		if (this.text === this.#saved) return;
		this.#saved = this.text;
		this.#save(this.text);
	}
}
