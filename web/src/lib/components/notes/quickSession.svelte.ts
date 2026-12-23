// One quick note while its dialog is open: known by its ID from the start, made at the
// first letter, picture or other thing in it, and from then on a note like any other.
// What is typed before the editor has loaded goes into its live document here.
import { mayEdit } from '../../subnotebookRole';
import { hasOnlyText, isUnmade, letGoOfBlank, makeNote, notMadeYet } from '../../sync/blankNotes';
import { SEND_EVERY } from '../../sync/liveBody';
import { engine } from '../../sync/engine.svelte';
import type { Note } from '../../sync/entities';
import { openText } from '../../sync/openTexts';
import { createNote } from '../../sync/notes';
import { PlainDoc } from '../../sync/plainDoc';
import { uuid } from '../../uuid';

export class QuickSession {
	readonly id = uuid();
	/** What is typed in the plain field, as the note's document. */
	readonly plain = new PlainDoc();
	/** The subnotebook it is to be made in, or null for Unfiled. */
	#chosen = $state<string | null>(null);
	#title = '';
	#titleTyped = false;
	/** Whether the editor has taken the plain field's place, and all that was in it. */
	#taken = false;
	#timer: ReturnType<typeof setTimeout> | undefined;
	/** The rows of its text made here. */
	#rows: string[] = [];
	/** Whether it was deleted here, for having nothing in it. */
	#letGo = false;
	#waiting: () => void;
	#closed: () => void;

	constructor(readonly ws: string) {
		this.#waiting = notMadeYet(this.id, () => this.#make());
		this.#closed = openText({ save: () => this.save() });
	}

	/** The note, once it is made. */
	get note(): Note | undefined {
		const note = engine.replica(this.ws)?.note(this.id);
		return note && !note.deletedAt ? note : undefined;
	}

	/** Whether somebody, or this person on another device, has deleted it or taken it out of sight. */
	get lost(): boolean {
		const { note } = this;
		return !note && !isUnmade(this.id) && !this.#letGo;
	}

	/** Where it is, or is to be made. */
	get place(): string | null {
		return this.note ? this.note.subnotebookId : this.#chosen;
	}

	/** Where it can go: Unfiled, and every subnotebook this person can write in. */
	get places(): (string | null)[] {
		const replica = engine.replica(this.ws);
		const all = (replica?.subnotebooks() ?? [])
			.map((p) => p.id)
			.filter((id) => mayEdit(this.ws, id));
		const { place } = this;
		return [null, ...all, ...(place !== null && !all.includes(place) ? [place] : [])];
	}

	/** Has a note that isn't made yet be made there. False if it is made, and has to be moved. */
	choose(subnotebookId: string | null): boolean {
		if (!isUnmade(this.id)) return false;
		this.#chosen = subnotebookId;
		return true;
	}

	#make() {
		if (this.#letGo) {
			this.#letGo = false;
			void engine.mutate(this.ws, 'note', this.id, { deleted_at: null }, { undoable: false });
			return;
		}
		this.#titleTyped = false;
		void createNote(
			this.ws,
			{ id: this.id, subnotebookId: this.#chosen, title: this.#title },
			{ undoable: false }
		);
	}

	/** Makes it, with nothing in it if that is how it is. */
	make() {
		makeNote(this.id);
	}

	/** What the plain field says now. */
	typed(text: string) {
		this.plain.set(text);
		if (isUnmade(this.id)) return this.save();
		this.#later();
	}

	/** What the title says now. */
	titled(title: string) {
		this.#title = title;
		this.#titleTyped = true;
		if (isUnmade(this.id)) return this.save();
		this.#later();
	}

	#later() {
		this.#timer ??= setTimeout(() => this.save(), SEND_EVERY);
	}

	/** Saves what is typed in the title and in the plain field, once there is something to keep. */
	save() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		const { ws, id } = this;
		if (!engine.replica(ws)) return;
		if (isUnmade(id) && !this.#title.trim() && (this.#taken || !this.plain.text.trim())) return;
		const title = this.#title.trim();
		void engine.together(
			ws,
			() => {
				makeNote(id);
				if (this.#titleTyped && this.note && this.note.title !== title)
					void engine.mutate(ws, 'note', id, { title });
				this.#titleTyped = false;
				const data = this.plain.take();
				if (!data) return;
				const row = uuid();
				this.#rows.push(row);
				void engine.mutate(ws, 'note_update', row, { note_id: id, data, deleted_at: null });
			},
			{ undoable: false }
		);
	}

	/**
	 * Deletes the note if there is nothing in it. `blank` is whether its text says
	 * nothing, or null when only the plain field has been written in: then nobody
	 * else may have written in it either.
	 */
	letGoIfBlank(blank: boolean | null) {
		const { ws, id } = this;
		if (!this.note) return;
		const nothing =
			blank ??
			(!this.plain.text.trim() &&
				engine
					.replica(ws)!
					.noteUpdates(id)
					.every((r) => this.#rows.includes(r.id)));
		if (!nothing || !hasOnlyText(ws, id)) return;
		this.#letGo = true;
		void letGoOfBlank(ws, id);
		// Written in once more, as after the browser's Back to the page, it is brought back.
		this.#waiting = notMadeYet(id, () => this.#make());
	}

	/** What was typed and not saved, being only spaces, for the editor to go on from. */
	left(): string | null {
		this.#taken = true;
		return this.plain.take();
	}

	/** Is over, once the editor has let go of the note: nothing more is made. */
	end() {
		clearTimeout(this.#timer);
		this.#closed();
		setTimeout(() => this.#waiting());
	}
}
