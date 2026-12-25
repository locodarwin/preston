// Text in a field that is saved as it is typed: every half second, and at once when the
// field is left or goes, or the app does. A change from another device shows at once, with
// the cursor where it was, and with what is typed here in it.
import {
	apart,
	backTo,
	madeFrom,
	merged,
	showIn,
	type Merged,
	type Stretch
} from '../../mergeWords';
import { engine } from '../../sync/engine.svelte';
import { openText, Steady } from '../../sync/openTexts';
import { settled } from '../../sync/settled';

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * How long after a save here a change from elsewhere may have been made without a sight of
 * it, in milliseconds. What is typed is sent every five seconds at least (sync/engine.svelte.ts).
 */
const UNSEEN = 10_000;
/** How long it may take until a save is among what is sent, in milliseconds. */
const JUST = 50;
/** How many of the last saves are remembered, for what others made of one of them. */
const SEEN = 32;

/** A text, and what was typed of it here last, without going elsewhere in between. */
interface Typed {
	text: string;
	own: Stretch;
	/** When it was saved. */
	at: number;
}
const untyped = (text: string): Typed => ({ text, own: [0, 0], at: 0 });
const isSpace = (letter: string | undefined) => !!letter && !/\S/.test(letter);

/** Where what was typed is in what came of it. */
function ownIn({ place }: Merged, [from, to]: Stretch): Stretch {
	const end = place(to);
	return [Math.min(place(from, true), end), end];
}

/** Whether what was typed here last is in a text, as words of their own if it is that. */
function has(text: string, { text: mine, own: [from, to] }: Typed): boolean {
	while (from < to && isSpace(mine[from])) from++;
	while (from < to && isSpace(mine[to - 1])) to--;
	if (from === to) return false;
	const run = mine.slice(from, to);
	const isAs = (a: string | undefined, b: string | undefined) => !a || isSpace(a) || a === b;
	for (let i = text.indexOf(run); i >= 0; i = text.indexOf(run, i + 1))
		if (isAs(text[i - 1], mine[from - 1]) && isAs(text[i + run.length], mine[to])) return true;
	return false;
}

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
	/** What was typed last of what is in the field: someone else's words don't go between. */
	#own: Stretch = [0, 0];
	/**
	 * A space in the field that is not saved, right after the cursor: someone else's words
	 * begin there, and the next letter is not to be one with them.
	 */
	#gap: number | undefined;
	/** Goes up when there is no more to wait for. */
	#turn = 0;
	/**
	 * What someone else's change may have been made from: what came from elsewhere last, and
	 * after it what was saved here since, which they may not have had yet.
	 */
	#seen = [untyped('')];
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
	#save: (text: string, was: string, own: Stretch) => void;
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
	 * What it saves with is told what the text was before, and what of that was typed here last.
	 *
	 * Without `words`, for a number or a date, two changes at once don't go together: the
	 * one being typed stays.
	 */
	constructor(
		save: (text: string, was: string, own: Stretch) => void,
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
		this.#seen = [untyped(stored)];
		this.#own = [0, 0];
		this.#gap = undefined;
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

	/** What was typed, as it is saved. */
	get #typed(): Typed {
		const gap = this.#gap;
		if (gap === undefined) return { text: this.text, own: this.#own, at: Date.now() };
		const at = (i: number) => (i > gap ? i - 1 : i);
		return {
			text: this.text.slice(0, gap) + this.text.slice(gap + 1),
			own: [at(this.#own[0]), at(this.#own[1])],
			at: Date.now()
		};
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
		const last = seen[seen.length - 1];
		const now = this.#typed;
		this.#saved = stored;
		if (!isNews) {
			// A space at the end of what was typed stays, though it is stored without.
			if (this.#sent !== undefined || this.#isBeside) return;
			seen[seen.length - 1] = { ...last, text: stored };
			if (!waits && !this.#same(stored, now.text)) this.#show(stored);
			return;
		}
		this.#seen = [untyped(stored)];
		this.#isCut = this.#isAnew = false;
		this.#isStored();
		// What it was before is an undo, or an edit that the server refused.
		const isBack = seen.slice(0, -1).some((s) => this.#same(s.text, stored));
		const isUnseen =
			this.#isTypedIn && seen.length > 1 && Date.now() - this.#lastSave < UNSEEN && !isBack;
		if (!waits && !(isUnseen && this.#isWords)) {
			this.#seen = [this.#inIt(last, stored)];
			// The space before the next word is typed already.
			const isMore = this.#isWords && this.#isTypedIn && this.#same(now.text, last.text);
			return isMore ? this.#put(last, stored) : this.#show(stored);
		}
		if (!this.#isWords) return;
		const at = this.#madeFrom(seen, stored);
		// With some forgotten, it may have been made from one of those.
		let base = seen[isCut && at === 1 ? 0 : at];
		// Two new texts: a word that both this one and the old one have was typed again.
		if (isAnew && madeFrom(['', base.text], stored) === 0) base = untyped('');
		this.#seen = [this.#inIt(base, stored)];
		const both = merged(base.text, last.text, stored, base.own);
		const sent = seen.length > 1 ? both.text : stored;
		if (this.#same(sent, stored)) return this.#put(base, stored);
		this.#put(last, sent);
		this.#sent = sent;
		this.#seen.push({ text: sent, own: ownIn(both, last.own), at: last.at });
		const turn = this.#turn;
		void settled.wait().then(() => {
			// The server has put them together, as a rule, and that came.
			if (turn !== this.#turn) return;
			this.#sent = undefined;
			if (this.#same(this.#typed.text, this.#saved)) return;
			// Someone who stopped to think finds their words there, and has them if they go on.
			if (this.#isShort) this.#isBeside = true;
			else this.#wait();
		});
	}
	/** Which of these someone else's text was made from. */
	#madeFrom(seen: Typed[], stored: string): number {
		// Not from one that was not sent: another took its place first, or it waits.
		const isSent = (from: number, to = Infinity) =>
			!settled.sent || settled.sent.some((t) => from <= t && t < to + JUST);
		const may = seen.filter((s, i) => !i || isSent(s.at, seen[i + 1]?.at));
		const far = ({ text }: Typed) => apart(text, stored);
		const known = may.findLast((s, i) => i > 0 && has(stored, s) && far(s) <= far(may[0]));
		const texts = may.map((s) => s.text);
		return seen.indexOf(known ?? may[madeFrom(texts, stored)]);
	}
	/** What was typed of a text, in one that was made from it. */
	#inIt({ text, own, at }: Typed, stored: string): Typed {
		return { text: stored, own: ownIn(merged(text, text, stored), own), at };
	}
	/** Shows what comes of a text, with what was typed since it was `base`. */
	#put(base: Typed, text: string) {
		const { text: mine } = this.#typed;
		this.#show(merged(base.text, mine, text, base.own));
	}
	#show(to: string | Merged) {
		const { text: before, own } = this.#typed;
		const both = typeof to === 'string' ? merged(before, before, to) : to;
		const [field, gap] = [this.#field, this.#gap];
		if (both.text === before && gap === undefined) return;
		let { text } = both;
		this.#own = ownIn(both, own);
		this.#gap = undefined;
		const isIn = !!field && field.ownerDocument.activeElement === field;
		const at = field?.selectionStart ?? 0;
		if (this.#isWords && isIn && at === field.selectionEnd) {
			const was = gap !== undefined && at > gap ? at - 1 : at;
			const back = backTo(field, text);
			const is = back ?? both.place(was);
			const isNew = back === undefined && !(was < before.length && both.place(was + 1) === is + 1);
			if (isNew && text[is] && !isSpace(text[is]) && (!is || isSpace(text[is - 1]))) {
				text = text.slice(0, is) + ' ' + text.slice(is);
				this.#gap = is;
				this.#own = this.#own.map((i) => (i > is ? i + 1 : i)) as Stretch;
			}
			showIn(field, text, is);
		} else showIn(field, text);
		this.text = text;
	}
	/** Takes note of where a letter was typed, or something taken out. */
	#changes(text: string) {
		const was = this.text;
		let tail = text.length - (this.#field?.selectionStart ?? text.length);
		if (tail > was.length || was.slice(was.length - tail) !== text.slice(text.length - tail)) {
			tail = 0;
			while (tail < Math.min(was.length, text.length) && was.at(-1 - tail) === text.at(-1 - tail))
				tail++;
		}
		let from = 0;
		while (from < Math.min(was.length, text.length) - tail && was[from] === text[from]) from++;
		const to = was.length - tail;
		const by = text.length - was.length;
		const [a, b] = this.#own;
		const goesOn = from <= b && to >= a;
		this.#own = goesOn ? [Math.min(a, from), Math.max(b, to) + by] : [from, to + by];
		if (this.#gap === undefined) return;
		let gap: number | undefined = this.#gap;
		if (gap >= to) gap += by;
		else if (gap >= from) gap = undefined;
		// Once there is a word before it, it is the space between that and theirs.
		this.#gap = gap !== undefined && (!gap || isSpace(text[gap - 1])) ? gap : undefined;
	}

	typed(text: string) {
		// Typed over all there was, of which a first letter can be the same.
		if (this.text.trim() && text.trim().length <= 1) this.#isAnew = true;
		this.#changes(text);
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
		if (this.#gap !== undefined || !this.#same(this.base, this.text)) this.#show(this.base);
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
		const { own } = this.#seen[this.#seen.length - 1];
		const now = this.#typed;
		if (now.text === was) return;
		this.#isStored();
		this.#saved = now.text;
		this.#seen.push(now);
		if (this.#seen.length > SEEN) {
			this.#seen.splice(1, 1);
			this.#isCut = true;
		}
		this.#lastSave = Date.now();
		this.#save(now.text, was, own);
	}
}
