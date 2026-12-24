// The cursor of someone writing in a note whose editor goes from under them and comes
// back: the server refused what they typed and the note is built again, or someone
// locked it, and unlocks it later. They may not have noticed, and type on: with no
// editor their keys would go nowhere, or be taken for shortcuts, and N opens a Quick note.
import type { Node as PMNode } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/core';

/** How long after the last key it is taken that they stopped typing, in milliseconds. */
const STOPPED = 1000;

export class HeldCursor {
	#keys: string[] = [];
	#hears = true;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		/** The document it is in. */
		readonly key: string,
		readonly at: number,
		/** The text it is in, as it was. */
		readonly doc: PMNode,
		/** They went elsewhere, and want it back no more. */
		readonly ongone: () => void
	) {
		window.addEventListener('keydown', this.#down, true);
		window.addEventListener('keypress', this.#press, true);
		window.addEventListener('pointerdown', this.#left, true);
		window.addEventListener('focusin', this.#left, true);
		this.#wait();
	}

	/** The note can't be written in for now: what they type does nothing. */
	lock() {
		this.#hears = false;
		this.#keys = [];
	}

	/** Puts the cursor in the editor that came, by the same words, and types what they typed. */
	putIn(editor: Editor) {
		const keys = this.#keys;
		this.done();
		const { schema, doc } = editor.state;
		const was = schema.nodeFromJSON(this.doc.toJSON());
		editor.commands.setTextSelection(placeNow(was, doc, this.at));
		editor.view.focus();
		for (const k of keys)
			if (k.length > 1) editor.commands.keyboardShortcut(k);
			else editor.view.dispatch(editor.state.tr.insertText(k));
	}

	done() {
		this.#stop();
		window.removeEventListener('pointerdown', this.#left, true);
		window.removeEventListener('focusin', this.#left, true);
	}

	#left = () => {
		this.done();
		this.ongone();
	};

	/** The page may have gone with its note, and then no editor comes. */
	#wait() {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => this.#stop(), STOPPED);
	}

	#stop() {
		clearTimeout(this.#timer);
		window.removeEventListener('keydown', this.#down, true);
		window.removeEventListener('keypress', this.#press, true);
	}

	#down = (e: KeyboardEvent) => {
		if (e.target !== document.body || e.ctrlKey || e.metaKey || e.altKey) return;
		const isLetter = e.key.length === 1;
		if (!isLetter && e.key !== 'Enter' && e.key !== 'Backspace') return;
		e.stopImmediatePropagation();
		this.#wait();
		// The letter itself comes next (#press), here or in the editor if that is back by then.
		if (isLetter) return;
		e.preventDefault();
		if (!this.#hears) return;
		if (e.key === 'Enter') this.#keys.push(e.shiftKey ? 'Shift-Enter' : 'Enter');
		// It takes back what was typed here. What was there before may be what was refused.
		else this.#keys.pop();
	};

	#press = (e: KeyboardEvent) => {
		if (e.target !== document.body || e.charCode < 32 || e.metaKey) return;
		if (e.ctrlKey && !e.altKey) return;
		e.preventDefault();
		e.stopImmediatePropagation();
		this.#wait();
		if (this.#hears) this.#keys.push(String.fromCodePoint(e.charCode));
	};
}

// A note that goes on in another as it is written in: a day whose ID can't be used any more
// (DailyNotes.svelte). That has an editor of its own, which the cursor is handed to.
/** The documents that go on, by key, each with the one it goes on in. */
const onward = new Map<string, string>();
let handed: HeldCursor | undefined;

/** Says that a document someone is writing in goes on in another, before its editor goes. */
export const goesOnIn = (from: string, to: string) => onward.set(from, to);

/** Hands the cursor of an editor that is going to the one its document goes on in. False if it goes on in none. */
export function handOn(key: string, editor: Editor): boolean {
	const to = onward.get(key);
	onward.delete(key);
	if (!to) return false;
	const { selection, doc } = editor.state;
	const held = new HeldCursor(to, selection.head, doc, () => {
		if (handed === held) handed = undefined;
	});
	handed?.done();
	handed = held;
	return true;
}

/** The cursor that was handed to a document's editor. */
export function handedTo(key: string): HeldCursor | undefined {
	if (handed?.key !== key) return undefined;
	const held = handed;
	handed = undefined;
	return held;
}

/** Where a place in one text is in another that differs from it in one stretch. */
export function placeNow(was: PMNode, now: PMNode, at: number): number {
	const start = was.content.findDiffStart(now.content);
	if (start === null || at <= start) return at;
	// Past the stretch it goes by what is after it.
	const end = was.content.findDiffEnd(now.content)!;
	return at >= end.a ? at - end.a + end.b : start;
}
