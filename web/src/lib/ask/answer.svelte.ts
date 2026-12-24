// The question that was asked last and its answer, for as long as the app is open: following
// a link in it and coming back finds it as it was. It is on no disk.
import { ApiError, messageOf } from '../api/client';
import { askPieces, bitsOf, type End, type Piece } from './pieces';

/** Where to ask: all notebooks that are on, one, or a subnotebook of it. */
export interface Place {
	ws: string | null;
	subnotebook: string | null;
}

class Answer {
	question = $state('');
	/** The question that the answer is to. */
	asked = $state('');
	place = $state.raw<Place | null>(null);
	pieces = $state.raw<Piece[]>([]);
	end = $state.raw<End | null>(null);
	error = $state('');
	/** Stopped by hand. */
	stopped = $state(false);
	#asking = $state.raw<AbortController | null>(null);

	readonly read = $derived(bitsOf(this.pieces));
	get busy() {
		return this.#asking !== null;
	}

	async ask(place: Place) {
		this.stop();
		const mine = new AbortController();
		this.#asking = mine;
		this.place = place;
		this.asked = this.question.trim();
		this.pieces = [];
		this.end = null;
		this.error = '';
		this.stopped = false;
		const body = {
			question: this.asked,
			notebookId: place.ws ?? undefined,
			subnotebookId: place.subnotebook ?? undefined
		};
		try {
			const end = await askPieces('/asking/questions', body, mine.signal, (piece) => {
				if (this.#asking === mine) this.pieces = [...this.pieces, piece];
			});
			if (this.#asking === mine) this.end = end;
		} catch (err) {
			if (this.#asking !== mine) return;
			this.error = err instanceof ApiError ? err.message : messageOf(err);
		} finally {
			if (this.#asking === mine) this.#asking = null;
		}
	}

	stop() {
		if (!this.#asking) return;
		this.stopped = true;
		this.#asking.abort();
		this.#asking = null;
	}

	clear() {
		this.stop();
		this.question = this.asked = this.error = '';
		this.pieces = [];
		this.end = null;
		this.stopped = false;
	}
}

export const answer = new Answer();
