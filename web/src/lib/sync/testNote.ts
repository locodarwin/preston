// For tests: a note's live document, open as the app has it. Apart from the rows
// (testRows.ts), which the browser tests read too, where the app is not loaded.
import type { DocRow } from './docRows';
import { LiveDoc } from './docs';
import type { Dropped } from './lost';
import type { Row } from './replica.svelte';

/** The rows of a document as the replica has them. */
export const noteRows = (rows: DocRow[]): Row[] =>
	rows.map(({ id, data }) => ({ entity: 'note_update', id, values: { data }, clocks: {} }));

/** A note's document whose typing is taken by hand rather than sent. `ours` typed here before. */
export class OpenNote extends LiveDoc {
	waiting = false;
	#sent: { data: string | null };

	constructor(rows: DocRow[], ours: Iterable<number> = []) {
		const sent: { data: string | null } = { data: null };
		super('w', 'p', async (_, data) => void (sent.data = data));
		this.#sent = sent;
		this.onchange = (typed) => (this.waiting ||= typed);
		this.sync(noteRows(rows));
		for (const client of ours) this.clients.add(client);
	}

	/** Takes rows from elsewhere. Returns the words of ours that were lost by them. */
	receive(rows: DocRow[]): Dropped[] {
		const lost: Dropped[] = [];
		this.onlost = (dropped) => lost.push(...dropped);
		this.sync(noteRows(rows));
		return lost;
	}

	/** What waits to be sent, as the data of one row, which counts as applied. Null when nothing does. */
	take(rowId: string): string | null {
		const had = new Set(this.applied);
		this.#sent.data = null;
		void this.flush();
		this.waiting = false;
		if (!this.#sent.data) return null;
		for (const id of [...this.applied]) if (!had.has(id)) this.applied.delete(id);
		this.applied.add(rowId);
		return this.#sent.data;
	}

	/** Lets it go. Returns what was typed and not sent, if anything was. */
	leave(): string | null {
		const left = this.take('left');
		void this.close();
		return left;
	}
}
