// One section's text on this device: a Yjs document made of the section's
// rows. What is typed here waits in it to be saved, and what comes from
// elsewhere goes in as one update, however many rows it came in, and says
// which words were lost by it (manuscript/lost.ts).
import * as Y from 'yjs';
import { receive, type Dropped } from '../../manuscript/lost';
import { fromBase64, merged, putIn, toBase64, type DocRow } from '../docRows';
import { FRAGMENT } from '../liveBody';

/** Marks what came from rows, so it is not saved again. */
export const FROM_ROWS = Symbol('rows');

/** A document holding the words of some text and nothing else, to be read until the real one comes. */
function standIn(text: string): Y.Doc {
	const doc = new Y.Doc();
	const lines = text.split(/\n{2,}/).filter((l) => l.trim());
	doc.getXmlFragment(FRAGMENT).push(
		lines.map((l) => {
			const p = new Y.XmlElement('paragraph');
			p.push([new Y.XmlText(l.trim())]);
			return p;
		})
	);
	return doc;
}

export class SectionDoc {
	readonly ydoc: Y.Doc;
	/** The rows that are in it. */
	readonly applied = new Set<string>();
	/** The Yjs clients that typed here, on this device: whose words are ours. */
	readonly clients = new Set<number>();
	#pending: Uint8Array[] = [];
	#stop: () => void;

	/**
	 * Given text and no rows, it is a stand-in: text written without a document,
	 * which the server makes one of, may be read and not changed until then. One
	 * made here would merge with the server's into the same words twice.
	 */
	constructor(
		readonly id: string,
		rows: DocRow[],
		text: string,
		typed: (doc: SectionDoc) => void
	) {
		this.standIn = !rows.length && !!text.trim();
		this.ydoc = this.standIn ? standIn(text) : new Y.Doc();
		if (rows.length) {
			for (const r of rows) this.applied.add(r.id);
			putIn(this.ydoc, rows, FROM_ROWS);
		}
		const heard = (update: Uint8Array, origin: unknown) => {
			if (origin === FROM_ROWS || this.standIn) return;
			this.#pending.push(update);
			this.clients.add(this.ydoc.clientID);
			typed(this);
		};
		this.ydoc.on('update', heard);
		this.#stop = () => this.ydoc.off('update', heard);
	}

	readonly standIn: boolean;

	/** Whether something typed here is not saved yet. */
	get waiting(): boolean {
		return this.#pending.length > 0;
	}

	/**
	 * Whether the section's rows are of another document than this one: a draft
	 * brought back a section that was gone for good, and wrote its text anew.
	 * Taken in, it would stand beside what is here, twice. Rows that the server
	 * merged into one still have what everyone wrote.
	 */
	isAnother(rows: DocRow[]): boolean {
		const here = this.ydoc.store.clients;
		if (!this.applied.size || !here.size || rows.some((r) => this.applied.has(r.id))) return false;
		const update = merged(rows);
		return !!update && ![...Y.decodeUpdate(update).structs].some((s) => here.has(s.id.client));
	}

	/** Takes the rows not in it yet. Returns the words that were lost by them. */
	receive(rows: DocRow[]): Dropped[] {
		const fresh = rows.filter((r) => !this.applied.has(r.id));
		for (const r of fresh) this.applied.add(r.id);
		const update = merged(fresh);
		return update ? receive(this.ydoc, update, FROM_ROWS) : [];
	}

	/** What waits to be saved, as the data of one row, which counts as applied. Null when nothing does. */
	take(rowId: string): string | null {
		const update = this.#take();
		if (!update) return null;
		this.applied.add(rowId);
		return toBase64(update);
	}
	/** Puts back what was taken and could not be saved. */
	putBack(rowId: string, data: string) {
		this.applied.delete(rowId);
		this.#pending.unshift(fromBase64(data));
	}

	#take(): Uint8Array | null {
		const all = this.#pending;
		this.#pending = [];
		return all.length > 1 ? Y.mergeUpdates(all) : (all[0] ?? null);
	}

	/** Lets it go. Returns what was typed and never saved, if anything was. */
	close(): string | null {
		this.#stop();
		const left = this.#take();
		this.ydoc.destroy();
		return left && toBase64(left);
	}
}
