// Text in a field that is saved as it is typed: every half second, and at once when the
// field is left or goes, or the app does. A change from another device shows at once, with
// the cursor where it was, and with what is typed and not saved yet in it.
import { mergeWords, showIn } from '../../mergeWords';
import { engine } from '../../sync/engine.svelte';
import { openText, Steady } from '../../sync/openTexts';

type Field = HTMLInputElement | HTMLTextAreaElement;

export class Draft {
	text = $state('');
	/** What was stored when the text was last that. */
	#saved = '';
	/** What came from elsewhere while a phone's keyboard was at a word, for once it is done. */
	#later: string | undefined;
	#composing = false;
	#field: Field | undefined;
	readonly #saving = new Steady(() => this.#store());
	#save: (text: string) => void;
	#closed: (() => void) | undefined;

	#means: (text: string) => string;
	#merge: (before: string, mine: string, theirs: string) => string;

	/**
	 * With `means`: what is stored of a text, for one that is not stored as it is typed. With
	 * `merge`: what becomes of two changes at once, for one that is not words.
	 */
	constructor(
		save: (text: string) => void,
		means = (text: string) => text.trim(),
		merge = mergeWords
	) {
		this.#save = save;
		this.#means = means;
		this.#merge = merge;
	}

	/** For the field itself: {@attach draft.field}. */
	field = (el: Field) => {
		this.#field = el;
		const begins = () => (this.#composing = true);
		const ends = () => {
			this.#composing = false;
			this.#catchUp();
		};
		el.addEventListener('compositionstart', begins);
		el.addEventListener('compositionend', ends);
		return () => {
			el.removeEventListener('compositionstart', begins);
			el.removeEventListener('compositionend', ends);
			this.#composing = false;
			if (this.#field === el) this.#field = undefined;
		};
	};

	/**
	 * What is stored now. Anything typed and not saved yet stays, and so does a space at
	 * the end of what is: it is stored without, and the next word may be on its way.
	 */
	follow(stored: string) {
		this.#later = stored;
		if (!this.#composing) this.#catchUp();
	}
	#catchUp() {
		const stored = this.#later;
		if (stored === undefined) return;
		this.#later = undefined;
		const mine = this.text;
		const isNews = this.#means(stored) !== this.#means(this.#saved);
		if (!this.#saving.waits) {
			if (this.#means(stored) !== this.#means(mine)) this.#show(stored);
		} else if (isNews) this.#show(this.#merge(this.#saved, mine, stored));
		this.#saved = stored;
	}
	#show(text: string) {
		showIn(this.#field, text);
		this.text = text;
	}

	typed(text: string) {
		this.text = text;
		this.#closed ??= openText({ save: () => this.flush() });
		this.#saving.typed();
	}

	/** Saves what waits now. */
	flush() {
		this.#catchUp();
		this.#saving.save();
	}

	/** The field is left. */
	left() {
		this.flush();
		engine.typed();
	}

	#store() {
		// Once the word is done.
		if (this.#composing && this.#later !== undefined) return this.#saving.typed();
		this.#closed?.();
		this.#closed = undefined;
		if (this.text === this.#saved) return;
		this.#saved = this.text;
		this.#save(this.text);
	}
}
