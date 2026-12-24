// Links the places where a note is named, one note after another. Apart from the page
// that shows them, so that it goes on when that is left. Each note is saved by itself:
// when Preston is closed halfway, those that were linked stay so, and the rest are
// still named without a link.
import { SvelteMap } from 'svelte/reactivity';
import { messageOf } from '../api/client';
import { noteTitle } from '../notes';
import { engine } from '../sync/engine.svelte';
import { toasts } from '../toasts.svelte';
import { MOVED_ON } from './unlinked';
import type { Unlinked } from './unlinkedIn';

interface Run {
	back: boolean;
	done: number;
	all: number;
	/** It takes long enough to say how far it is. */
	slow: boolean;
	stopped: boolean;
}

/** How long it goes on before the page may draw, and until it says how far it is. */
const STRETCH = 25;
const SLOW = 300;

const number = (n: number) => n.toLocaleString('en-US');

class Linking {
	/** What is being done for a note, by its ID. */
	runs = new SvelteMap<string, Run>();

	/** Links these places to a note, and says so, with a way back for all of them. */
	async link(ws: string, to: string, places: Unlinked[]) {
		if (this.runs.has(to)) return;
		const undos: (() => Promise<boolean>)[] = [];
		let linked = 0;
		let left = 0;
		let error: unknown;
		const notes = [...new Set(places.map((p) => p.id))];
		await this.#each(to, false, notes, async (id) => {
			const here = places.filter((p) => p.id === id);
			try {
				const { linkNames } = await import('./linkNames');
				const shown = here.map((p) => p.place);
				const did = await linkNames(ws, id, to, shown);
				if (did) undos.push(did.undo);
				linked += did?.linked ?? 0;
				left += did?.left ?? 0;
				if (did?.left) error ??= new Error(MOVED_ON);
			} catch (err) {
				left += here.length;
				error ??= err;
			}
		});
		const note = engine.replica(ws)?.note(places[0].id);
		if (undos.length)
			toasts.show(
				places.length === 1 && note
					? `Linked in "${noteTitle(note)}"`
					: `Linked ${number(linked)} of ${number(places.length)} places`,
				{ onundo: () => void this.#back(to, undos) }
			);
		if (error)
			toasts.error((places.length === 1 ? '' : `${number(left)} not linked. `) + messageOf(error));
	}

	/** Leaves the rest as it is. What was linked stays, with its way back. */
	stop(to: string) {
		const run = this.runs.get(to);
		if (run && !run.back) this.runs.set(to, { ...run, stopped: true });
	}

	async #back(to: string, undos: (() => Promise<boolean>)[]) {
		while (this.runs.has(to)) await new Promise((done) => setTimeout(done, STRETCH));
		let error: unknown;
		await this.#each(to, true, undos, async (undo) => {
			try {
				await undo();
			} catch (err) {
				error = err;
			}
		});
		if (error) toasts.error(messageOf(error));
	}

	async #each<T>(to: string, back: boolean, all: T[], act: (one: T) => Promise<void>) {
		const run = { back, done: 0, all: all.length, slow: false, stopped: false };
		this.runs.set(to, run);
		const began = performance.now();
		let since = began;
		for (const [done, one] of all.entries()) {
			// Also when that was pressed while a note was saved.
			if (this.runs.get(to)?.stopped) break;
			const now = performance.now();
			if (now - since > STRETCH) {
				this.runs.set(to, { ...run, done, slow: now - began > SLOW });
				await new Promise((next) => setTimeout(next));
				if (this.runs.get(to)?.stopped) break;
				since = performance.now();
			}
			await act(one);
		}
		this.runs.delete(to);
	}
}

export const linking = new Linking();
