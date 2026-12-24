// Text in a field that is saved as it is typed: every half second, and at once when the
// field is left or goes, or the app does. A change from another device shows at once, with
// the cursor where it was, and with what is typed here in it.
import { madeFrom, mergeWords, showIn } from '../../mergeWords';
import { engine } from '../../sync/engine.svelte';
import { openText, Steady } from '../../sync/openTexts';
import { settled } from '../../sync/settled';

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * How long after a save here a change from elsewhere may have been made without a sight of
 * it, in milliseconds. What is typed is sent every five seconds at least (sync/engine.svelte.ts).
 */
const UNSEEN = 10_000;
/** How many of the last saves are remembered, for what others made of one of them. */
const SEEN = 32;

export class Draft {
	text = $state('');
	/** What is stored, as far as is known here. */
	#saved = '';
	/**
	 * That with what was saved here and is on its way to the server, if what is stored came
	 * from there without it. The server puts the two together itself (Op.was), so this is
	 * what the next save is a change to, and the words are not sent twice.
	 */
	#sent: string | undefined;
	/** The field shows words that the server has let go of, until it is left. */
	#isBeside = false;
	/** Goes up when there is no more to wait for. */
	#turn = 0;
	/**
	 * What someone else's change may have been made from: what came from elsewhere last, and
	 * after it what was saved here since, which they may not have had yet.
	 */
	#seen = [''];
	/** Saves between the first of those and the others are forgotten. */
	#isCut = false;
	/** All of the text was typed since the first of those: none of its words are from that. */
	#isAnew = false;
	#lastSave = 0;
	/** What came from elsewhere while the field was not to be changed, for once it may be. */
	#later: string | undefined;
	/** A phone's keyboard is at a word. */
	#composing = false;
	#field: Field | undefined;
	readonly #saving = new Steady(() => this.#store(false));
	#save: (text: string, was: string) => void;
	/** Whether it is the title of something. */
	#isTitle: boolean;
	/** Whether the server's word stands where two put others in the place of the same words. */
	#isShort: boolean;
	/** The title was emptied, which is not saved yet. */
	#isEmptied = false;
	/** Whether anything was typed since the field was last left. */
	#isTypedIn = false;
	#isWords: boolean;
	/** Whether two texts are saved as the same thing. */
	#same: (a: string, b: string) => boolean;
	#closed: (() => void) | undefined;

	/**
	 * With `title`, an emptied field is saved once it is left, and not while something else
	 * may be about to be typed in it: the server gives links to a note its new
	 * title, and links to one without a title would stay as they were from then on.
	 *
	 * In a title, or with `short`, of two who put other words in the place of the same ones
	 * the server keeps the newest, and that stands, unless who is in the field types on.
	 *
	 * Without `words`, for a number or a date, two changes at once don't go together: the
	 * one being typed stays.
	 */
	constructor(
		save: (text: string, was: string) => void,
		{
			title = false,
			short = false,
			words = true,
			same = (a: string, b: string) => a.trim() === b.trim()
		} = {}
	) {
		this.#save = save;
		this.#same = same;
		this.#isTitle = title;
		this.#isShort = title || short;
		this.#isWords = words;
	}

	get #waits() {
		return this.#saving.waits || this.#isEmptied;
	}
	/** Whether what is in the field is to be left alone for now. */
	get #isHeld() {
		return this.#composing || (this.#isTitle && this.#waits && !this.text.trim());
	}

	/** For the field itself: {@attach draft.field}. */
	field = (el: Field) => {
		this.#field = el;
		const begins = () => (this.#composing = true);
		const ends = () => {
			this.#composing = false;
			if (!this.#isHeld) this.#catchUp(this.#waits);
		};
		el.addEventListener('compositionstart', begins);
		el.addEventListener('compositionend', ends);
		return () => {
			el.removeEventListener('compositionstart', begins);
			el.removeEventListener('compositionend', ends);
			this.#composing = false;
			if (this.#field !== el) return;
			this.#field = undefined;
			this.#turn++;
		};
	};

	/** The field is for something else from now on, which holds this. */
	begin(stored: string) {
		this.drop();
		this.text = this.#saved = stored;
		// The page may not write it there: the field was changed past it (showIn), and what the
		// page wrote last can be this very text.
		if (this.#field && this.#field.value !== stored) this.#field.value = stored;
		this.#seen = [stored];
		this.#isCut = this.#isAnew = false;
		this.#isStored();
	}
	/** What is stored is all there is. */
	#isStored() {
		this.#sent = undefined;
		this.#isBeside = false;
		this.#turn++;
	}

	/** What the next save is a change to (Op.was). */
	get base() {
		return this.#sent ?? this.#saved;
	}

	/** What is stored now. */
	follow(stored: string) {
		this.#later = stored;
		if (!this.#isHeld) this.#catchUp(this.#waits);
	}

	/**
	 * Takes up what is stored. If it is news, what was typed here and whoever wrote it can't
	 * have known goes in with it: all that is not saved yet, and what was saved a moment ago.
	 */
	#catchUp(waits: boolean) {
		const stored = this.#later;
		if (stored === undefined) return;
		this.#later = undefined;
		const isNews = !this.#same(stored, this.#saved);
		const [seen, isCut, isAnew] = [this.#seen, this.#isCut, this.#isAnew];
		this.#saved = stored;
		if (!isNews) {
			// A space at the end of what was typed stays, though it is stored without.
			if (this.#sent !== undefined || this.#isBeside) return;
			seen[seen.length - 1] = stored;
			if (!waits && !this.#same(stored, this.text)) this.#show(stored);
			return;
		}
		this.#seen = [stored];
		this.#isCut = this.#isAnew = false;
		this.#isStored();
		// What it was before is an undo, or an edit that the server refused.
		const isBack = seen.slice(0, -1).some((s) => this.#same(s, stored));
		const isUnseen =
			this.#isTypedIn && seen.length > 1 && Date.now() - this.#lastSave < UNSEEN && !isBack;
		if (!waits && !(isUnseen && this.#isWords)) return this.#show(stored);
		if (!this.#isWords) return;
		const at = madeFrom(seen, stored);
		// With some forgotten, it may have been made from one of those.
		let base = seen[isCut && at === 1 ? 0 : at];
		// Two new texts: a word that both this one and the old one have was typed again.
		if (isAnew && madeFrom(['', base], stored) === 0) base = '';
		const last = seen[seen.length - 1];
		const sent = seen.length > 1 ? mergeWords(base, last, stored) : stored;
		if (this.#same(sent, stored)) return this.#show(mergeWords(base, this.text, stored));
		this.#show(mergeWords(last, this.text, sent));
		this.#sent = sent;
		this.#seen.push(sent);
		const turn = this.#turn;
		void settled.wait().then(() => {
			// The server has put them together, as a rule, and that came.
			if (turn !== this.#turn) return;
			this.#sent = undefined;
			if (this.#same(this.text, this.#saved)) return;
			// Someone who stopped to think finds their words there, and has them if they go on.
			if (this.#isShort) this.#isBeside = true;
			else this.#wait();
		});
	}
	#show(text: string) {
		if (text === this.text) return;
		showIn(this.#field, text);
		this.text = text;
	}

	typed(text: string) {
		// Typed over all there was, of which a first letter can be the same.
		if (this.text.trim() && text.trim().length <= 1) this.#isAnew = true;
		this.text = text;
		this.#isTypedIn = true;
		this.#isEmptied = false;
		this.#wait();
	}
	/** Has what is in the field saved in a moment. */
	#wait() {
		this.#closed ??= openText({ save: (leaving) => this.flush(leaving) });
		this.#saving.typed();
	}

	/** The field is left, or may be: of several left together, one was typed in. */
	left() {
		this.flush(true);
		this.#catchUp(false);
		// What came just now may have been put together with what was typed a moment ago.
		this.flush(true);
		// It was typed in, and left: what comes next is another step of undo.
		if (this.#isTypedIn) engine.typed();
		this.#isTypedIn = false;
		if (!this.#same(this.base, this.text)) this.#show(this.base);
		this.#isBeside = false;
	}

	/** What waits is not wanted, though what came from elsewhere is. */
	drop() {
		this.#catchUp(this.#waits);
		this.#saving.stop();
		this.#isTypedIn = this.#isEmptied = false;
		this.#closed?.();
		this.#closed = undefined;
	}

	/** Saves what waits now. */
	flush(leaving = false) {
		if (!this.#waits) return;
		this.#saving.stop();
		this.#store(leaving);
	}

	#store(leaving: boolean) {
		this.#isEmptied = this.#isTitle && !leaving && !this.text.trim();
		if (this.#isEmptied) return;
		// Once the word is done.
		if (this.#composing && this.#later !== undefined && !leaving) return this.#wait();
		this.#catchUp(true);
		this.#closed?.();
		this.#closed = undefined;
		const was = this.base;
		if (this.text === was) return;
		this.#isStored();
		this.#saved = this.text;
		this.#seen.push(this.text);
		if (this.#seen.length > SEEN) {
			this.#seen.splice(1, 1);
			this.#isCut = true;
		}
		this.#lastSave = Date.now();
		this.#save(this.text, was);
	}
}
