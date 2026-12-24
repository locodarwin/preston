// Recordings on their way to becoming text (docs/spoken.ts). Kept beside the players, since
// a player is made anew when its place in the note is.
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { announce } from '../announce.svelte';
import { ApiError, messageOf } from '../api/client';
import { askPieces } from '../ask/pieces';
import { toWrite } from './toWrite';

interface Job {
	stop: AbortController;
	/** What went wrong, or '' while it is at work. */
	wrong: string;
}

class Writing {
	#jobs = new SvelteMap<string, Job>();
	/** The addresses of the sounds that have their text under them. */
	#written = new SvelteSet<string>();
	#players = new Map<string, number>();

	isBusy = (id: string) => this.#jobs.get(id)?.wrong === '';
	wrong = (id: string) => this.#jobs.get(id)?.wrong ?? '';
	isWritten = (src: string) => this.#written.has(src);

	/** Notes whether a sound has its text. Called as the note is drawn, so mostly for nothing. */
	saw(src: string, has: boolean) {
		if (has === this.#written.has(src)) return;
		if (has) this.#written.add(src);
		else this.#written.delete(src);
	}

	/** Has a recording turned into text, and puts that into its note. */
	async start(ws: string, id: string, put: (text: string) => boolean): Promise<void> {
		if (this.isBusy(id)) return;
		const stop = new AbortController();
		this.#jobs.set(id, { stop, wrong: '' });
		let text = '';
		try {
			await askPieces(
				`/notebooks/${ws}/attachments/${id}/words`,
				undefined,
				stop.signal,
				(p) => (text += p.text ?? '')
			);
			if (stop.signal.aborted) return;
			this.#jobs.delete(id);
			toWrite.done(id);
			if (put(text)) announce('The recording is now text, under it');
			else this.#jobs.set(id, { stop, wrong: 'The text could not be put into the note.' });
		} catch (err) {
			if (stop.signal.aborted) return;
			const wrong = messageOf(err);
			this.#jobs.set(id, { stop, wrong });
			// Refused, it is asked again by pressing. Without a connection, by itself later.
			if (err instanceof ApiError && err.status) toWrite.done(id);
			announce(wrong);
		}
	}

	/** Ends it for good: it is not begun again by itself. */
	stop(id: string) {
		toWrite.done(id);
		this.#end(id);
	}
	#end(id: string) {
		this.#jobs.get(id)?.stop.abort();
		this.#jobs.delete(id);
	}

	/** A player of it is on the page. What this gives says that it is no more: with none left a
	 * moment later, its note was closed, and there is nowhere to put the text. */
	shown(id: string): () => void {
		this.#players.set(id, (this.#players.get(id) ?? 0) + 1);
		return () => {
			const left = this.#players.get(id)! - 1;
			if (left) this.#players.set(id, left);
			else this.#players.delete(id);
			setTimeout(() => this.#players.has(id) || this.#end(id), 1000);
		};
	}
}

export const writing = new Writing();
