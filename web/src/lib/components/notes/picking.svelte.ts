// Several notes picked in a list, to move or delete them together. What is picked is
// only ever among the notes that are there: one that someone else deletes or moves
// away is no longer picked.
/* eslint-disable svelte/prefer-svelte-reactivity -- each set is replaced whole, never changed */
import type { Note } from '../../sync/entities';
import { childrenOf } from './noteList';

/** What a row of a list needs to pick its note, or null where nothing is picked. */
export interface Pick {
	has: (id: string) => boolean;
	/** Whether any is, or the person said they are picking: every row shows its box. */
	on: boolean;
	/** Whether a click on a row picks it rather than opening it. */
	byRow: boolean;
	/** Picks or unpicks one; with `range`, all from the last one picked to it. `rows` are those shown, in order. */
	set: (id: string, on: boolean, rows: string[], range?: boolean) => void;
	all: () => void;
	clear: () => void;
}

/** The rows from one to another, both included, whichever comes first; the one alone if the other isn't there. */
export function between(rows: string[], from: string | null, to: string): string[] {
	const [a, b] = [from === null ? -1 : rows.indexOf(from), rows.indexOf(to)];
	if (a < 0 || b < 0) return [to];
	return rows.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Notes in the order a tree has them, those that are folded away too. */
export function treeOrder(notes: Note[]): Note[] {
	const kids = childrenOf(notes);
	const seen = new Set<string>();
	const out: Note[] = [];
	const walk = (list: Note[]) => {
		for (const p of list) {
			if (seen.has(p.id)) continue;
			seen.add(p.id);
			out.push(p);
			walk(kids.get(p.id) ?? []);
		}
	};
	walk(kids.get(null) ?? []);
	walk(notes);
	return out;
}

export class Picking implements Pick {
	#ids = $state.raw<ReadonlySet<string>>(new Set());
	#anchor: string | null = null;
	/** Whether the person said they are picking, with nothing picked yet or something. */
	byRow = $state(false);

	/** `notes` are those that can be picked, in order; `said` hears how many are after each change. */
	constructor(
		readonly notes: () => Note[],
		readonly said: (count: number) => void = () => {}
	) {}

	/** Those picked, in order. */
	readonly picked = $derived.by(() =>
		this.#ids.size ? this.notes().filter((p) => this.#ids.has(p.id)) : []
	);
	readonly #here = $derived(new Set(this.picked.map((p) => p.id)));

	has = (id: string) => this.#here.has(id);
	get on() {
		return this.byRow || this.picked.length > 0;
	}

	set = (id: string, on: boolean, rows: string[], range = false) => {
		const next = new Set(this.#here);
		for (const x of range ? between(rows, this.#anchor, id) : [id])
			if (on) next.add(x);
			else next.delete(x);
		this.#anchor = id;
		this.#take(next);
	};
	all = () => this.#take(new Set(this.notes().map((p) => p.id)));
	/** Leaves only these picked, such as those that could not be moved. */
	only(ids: Iterable<string>) {
		this.#ids = new Set(ids);
	}
	/** Picks nothing. False if there was nothing to clear. */
	clear = (): boolean => {
		if (!this.on) return false;
		this.byRow = false;
		this.#anchor = null;
		this.#take(new Set());
		return true;
	};
	#take(next: ReadonlySet<string>) {
		this.#ids = next;
		this.said(this.picked.length);
	}
}
