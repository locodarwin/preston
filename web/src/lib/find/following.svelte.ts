// A search whose answer follows the notes: the search box's, and a saved search's page.
import { untrack } from 'svelte';
import { engine } from '../sync/engine.svelte';
import { find, wordsOf, type Hit } from './finder';
import type { Filter } from './match';
import { parseQuery } from './query';

export interface Asking {
	ws: string;
	words: string;
	filters: Filter[];
}

/** Made as a component is: it lives as long as that. */
export class Following {
	#hits = $state.raw<Hit[]>([]);
	/** The words those were found by, folded. */
	words = $state.raw<string[]>([]);
	/** Whether they are all there is to what is asked now. */
	done = $state(false);
	/** Without what went out of sight since, at once. */
	readonly hits: Hit[] = $derived.by(() => {
		const r = engine.replica(this.#asked()?.ws ?? '');
		return r ? this.#hits.filter((h) => r.isLive(h.id)) : [];
	});

	#asked: () => Asking | null;
	#stop: AbortController | undefined;
	#again: ReturnType<typeof setTimeout> | undefined;

	/**
	 * Looks for what `asked` says, again for each change of it, and for nothing while it
	 * is null. `ondone` hears each time that all of it is there.
	 */
	constructor(asked: () => Asking | null, ondone?: () => void) {
		this.#asked = asked;
		const run = () => {
			this.#halt();
			const what = asked();
			if (!what) return;
			const mine = (this.#stop = new AbortController());
			this.done = false;
			const terms = parseQuery(what.words);
			void find(
				what.ws,
				{ terms, filters: what.filters },
				(found, all) => {
					if (mine.signal.aborted) return;
					this.words = wordsOf(terms);
					this.#hits = found;
					this.done = all;
					if (all) ondone?.();
				},
				mine.signal
			);
		};
		const isAsked = $derived(asked() !== null);
		$effect(() => {
			const what = asked();
			void what?.words;
			void what?.filters;
			untrack(run);
		});
		// It follows the notes, but not each letter that someone types in one.
		$effect(() => {
			if (!isAsked) return;
			void engine.replica(asked()!.ws)?.changes;
			untrack(() => (this.#again ??= setTimeout(run, 400)));
		});
		$effect(() => {
			if (!isAsked) return;
			// Today is another day by then, perhaps.
			const back = () => document.visibilityState === 'visible' && run();
			document.addEventListener('visibilitychange', back);
			return () => {
				document.removeEventListener('visibilitychange', back);
				this.#halt();
				// Nothing of the notes stays behind a closed box.
				this.#hits = [];
			};
		});
	}

	#halt() {
		clearTimeout(this.#again);
		this.#again = undefined;
		this.#stop?.abort();
	}
}
