// The notes someone opened: the last of them, for the command palette, which this device
// remembers; and the way through them in this window, to go back and forward along. The
// browser's own Back also stops at every other page, and at each step within a note.
import { goto } from '$app/navigation';
import { noteAddress, noteHref } from './notes';
import { session } from './session.svelte';
import { engine } from './sync/engine.svelte';
import type { Note } from './sync/entities';

// Under a preston. key, so signing out forgets it.
const KEY = 'preston.notes.recent';
const KEEP = 60;
const FAR = 200;

interface Opened {
	ws: string;
	id: string;
}

function read(): Opened[] {
	try {
		const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		return Array.isArray(v)
			? v.filter((o) => typeof o?.ws === 'string' && typeof o?.id === 'string')
			: [];
	} catch {
		return [];
	}
}

/** A note of the notebook in view as it is now, if it is still there to open. */
function live({ ws, id }: Opened): Note | undefined {
	const replica = ws === session.notebook?.id ? engine.replica(ws) : undefined;
	return replica?.isLive(id) ? replica.note(id) : undefined;
}

class Way {
	/** The note on the screen, or null. */
	shown = $state.raw<string | null>(null);
	#way = $state.raw<Opened[]>([]);
	#at = $state(-1);

	/** Puts down that a note is on the screen. Returns what says that it no longer is. */
	show(ws: string, id: string): () => void {
		this.shown = id;
		this.visit(ws, id);
		return () => {
			if (this.shown === id) this.shown = null;
		};
	}

	visit(ws: string, id: string) {
		const all = read().filter((o) => o.id !== id);
		try {
			localStorage.setItem(KEY, JSON.stringify([{ ws, id }, ...all].slice(0, KEEP)));
		} catch {
			// Not remembered, then.
		}
		if (this.#way[this.#at]?.id === id) return;
		this.#way = [...this.#way.slice(0, this.#at + 1), { ws, id }].slice(-FAR);
		this.#at = this.#way.length - 1;
	}

	/** The next step back (-1) or forward (1) to a note that is still there, or -1. */
	#next(by: -1 | 1): number {
		// From a page without a note, back is to the last one.
		if (by < 0 && !this.shown && live(this.#way[this.#at] ?? { ws: '', id: '' })) return this.#at;
		const from = this.#way[this.#at]?.id;
		for (let i = this.#at + by; i >= 0 && i < this.#way.length; i += by)
			if (this.#way[i].id !== from && live(this.#way[i])) return i;
		return -1;
	}
	can = (by: -1 | 1): boolean => this.#next(by) >= 0;

	/** Goes to the note before or after this one on the way. */
	async go(by: -1 | 1) {
		const to = this.#next(by);
		if (to < 0) return;
		this.#at = to;
		const { ws, id } = this.#way[to];
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- both resolve it
		await goto(noteAddress(engine.replica(ws)!, id) ?? noteHref({ id }));
	}
}

export const way = new Way();

/** The notes of a notebook that were opened last here, the latest first. */
export function recentNotes(ws: string, most: number): Note[] {
	const out: Note[] = [];
	for (const o of read()) {
		const note = o.ws === ws ? live(o) : undefined;
		if (note) out.push(note);
		if (out.length === most) break;
	}
	return out;
}
