// The pictures of whoever is signed in that wait on this device to be sent, in every
// tab: which they are and what they are on, and not the pictures themselves. Small, for
// the sync dot and the notes; what sends them (pictures.ts) loads when there are some.
import { SvelteMap } from 'svelte/reactivity';
import { local, picturesHere, type Waits } from './db';
import { engine } from './engine.svelte';
import { follow } from './follow';

class WaitingPictures {
	#all = new SvelteMap<string, Waits>();
	/** How many there are. */
	count = $derived(this.#all.size);

	has(id: string): boolean {
		return this.#all.has(id);
	}
	/** Those of a note, the first kept first. */
	idsOn(noteId: string): string[] {
		return [...this.#all.values()]
			.filter((p) => p.note === noteId)
			.map((p) => p.id)
			.sort();
	}
	/** Whether a note has any. */
	on(noteId: string): boolean {
		return this.idsOn(noteId).length > 0;
	}
	/** Says at once what this tab has just kept, or no longer keeps. */
	add(p: Waits) {
		this.#all.set(p.id, p);
	}
	drop(id: string) {
		this.#all.delete(id);
	}

	/**
	 * Those that could go now, by ID: the server is there, and has a note that takes
	 * them. Another one is why to try.
	 */
	ready = $derived(
		engine.state === 'offline' || engine.state === 'paused'
			? ''
			: [...this.#all.values()]
					.filter((p) => canGo(p))
					.map((p) => p.id)
					.join()
	);

	/** Follows a person's; returns how to stop. */
	follow(user: string | undefined): () => void {
		this.#all.clear();
		if (!user) return () => {};
		const stop = follow(
			() => picturesHere(),
			(all) => {
				const now = all.filter((p) => p.user === user);
				for (const id of [...this.#all.keys()])
					if (!now.some((p) => p.id === id)) this.#all.delete(id);
				for (const p of now) this.#all.set(p.id, p);
			},
			(err) => console.warn('Preston: waiting pictures could not be counted:', err)
		);
		// A voice note whose page closed as it was recorded becomes one of them.
		const stopLeft = follow(
			() => local.recordings.toCollection().primaryKeys(),
			(all) => all.length && void import('../recording/left').then((m) => m.takeOver(user)),
			() => {}
		);
		return () => {
			stop();
			stopLeft();
			this.#all.clear();
		};
	}
}

/** Whether what a picture is on may take it, as far as this device knows. */
function canGo(p: Waits): boolean {
	const replica = engine.replica(p.ws);
	if (!replica || !engine.hasCopy(p.ws)) return false;
	const note = replica.get('note', p.note)?.values;
	return !p.note || !note || (note.deleted_at == null && !note.locked_by);
}

export const waiting = new WaitingPictures();
