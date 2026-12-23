// Notes dragged out of a list to a subnotebook or to Unfiled in the left pane. The lists
// say what is dragged and where the pointer is, the left pane's rows say what place each
// is (place()), and CarriedNotes.svelte shows what is in hand and where it will land.
import type { Note } from '../../sync/entities';

/** What is dragged, and what the page it is from says of each place it may go. */
export interface Load {
	/** The note under the pointer. */
	one: Note;
	/** All that a place in the left pane gets: that one, or all those picked. */
	notes: Note[];
	/** A place's name. */
	name: (place: string | null) => string;
	/** Why a place does not take them, or null if it does. */
	why: (place: string | null) => string | null;
	drop: (place: string | null) => void;
}

const UNFILED = 'unfiled';

export class Carrying {
	load = $state.raw<Load | null>(null);
	at = $state.raw({ x: 0, y: 0 });
	/** The place under the pointer: null is Unfiled, undefined none. */
	over = $state.raw<string | null | undefined>(undefined);
	#listening: AbortController | null = null;

	/** Starts, once the pointer has gone far enough to mean it. */
	lift(load: Load) {
		this.cancel();
		this.load = load;
		const { signal } = (this.#listening = new AbortController());
		window.addEventListener(
			'keydown',
			(e) => {
				if (e.key !== 'Escape') return;
				// This Escape only lets go: it does not also clear what is picked.
				e.preventDefault();
				e.stopImmediatePropagation();
				this.cancel();
			},
			{ capture: true, signal }
		);
		// The left pane scrolled under a pointer that stays still.
		window.addEventListener('scroll', () => this.moved(this.at.x, this.at.y), {
			capture: true,
			passive: true,
			signal
		});
		// After the list has heard it. A row that went while it was dragged hears nothing.
		for (const type of ['pointerup', 'pointercancel', 'blur'])
			window.addEventListener(type, () => this.cancel(), { signal });
	}

	/** Whether the pointer is over a place in the left pane, taking them or not. */
	moved(x: number, y: number): boolean {
		if (!this.load) return false;
		this.at = { x, y };
		const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-note-place]');
		const id = row?.dataset.notePlace;
		this.over = id === UNFILED ? null : id;
		return id !== undefined;
	}

	/** Lets go of them where they are. Whether that was on a place, taking them or not. */
	drop(): boolean {
		const { load, over } = this;
		this.cancel();
		if (!load || over === undefined) return false;
		if (load.why(over) === null) load.drop(over);
		return true;
	}

	cancel() {
		this.#listening?.abort();
		this.#listening = null;
		this.load = null;
		this.over = undefined;
	}

	/** Whether a note goes if they are let go now: among its own notes, only the one in hand. */
	holds(id: string): boolean {
		const { load, over } = this;
		if (!load) return false;
		return over === undefined ? load.one.id === id : load.notes.some((p) => p.id === id);
	}

	/** What makes a link in the left pane a place to drop notes on. */
	place(id: string | null) {
		const takes = this.load ? this.load.why(id) === null : undefined;
		return {
			'data-note-place': id ?? UNFILED,
			'data-landing':
				takes === undefined ? undefined : !takes ? 'no' : this.over === id ? 'here' : undefined
		};
	}
}

export const carrying = new Carrying();
