// Live documents on the device: a section's or a page's body as a Yjs
// document, built from its section_update or page_update rows. Edits made here
// go out as new rows, at most one every half second while someone types and
// at once when the editor closes; rows that arrive from elsewhere are
// applied as they come. The server renders the document into the section's or
// page's body, which everything else reads.
import * as Y from 'yjs';
import {
	applyAwarenessUpdate,
	Awareness,
	encodeAwarenessUpdate,
	removeAwarenessStates
} from 'y-protocols/awareness';
import { uuid } from '../uuid';
import { engine } from './engine.svelte';
import { keepTyping } from '../recovered/keep';
import { receive, type Dropped } from '../manuscript/lost';
import { docRows, fromBase64, merged, putIn, toBase64, type DocRow } from './docRows';
import { FRAGMENT, ROWS, type DocKind } from './liveBody';
import type { Row } from './replica.svelte';

export { editable, FRAGMENT, ROWS } from './liveBody';
export { fromBase64, toBase64 } from './docRows';

/** How long typing gathers before it is sent, in milliseconds. */
export const SEND_EVERY = 500;

/** Marks updates that came from rows, so they are not sent back. */
const FROM_ROWS = Symbol('rows');

/** What a live document belongs to: a section's body, or a page's. */
export interface DocTarget {
	kind: DocKind;
	id: string;
}

export class LiveDoc {
	readonly ydoc = new Y.Doc();
	/** The rows that are in it. */
	readonly applied = new Set<string>();
	/** The Yjs clients that wrote here, on this device: whose words are ours. */
	readonly clients = new Set<number>();
	/** Hears of the words of ours that rows from elsewhere took away (manuscript/lost.ts). */
	onlost: ((dropped: Dropped[]) => void) | undefined;
	/** Hears that something was written here, or came from elsewhere. */
	onchange: ((typed: boolean) => void) | undefined;
	/** Hears of each row made here. */
	onsend: ((rowId: string) => void) | undefined;
	#pending: Uint8Array[] = [];
	#timer: ReturnType<typeof setTimeout> | undefined;
	#closed = false;
	// A page going away (a reload, a closed tab, a phone putting it aside) never
	// reaches the next send, so what was typed goes now: engine.mutate keeps it on
	// the device before it returns.
	#leaving = (e: Event) => {
		if (e.type === 'pagehide' || document.visibilityState === 'hidden') void this.flush();
	};

	constructor(
		readonly ws: string,
		readonly target: DocTarget,
		/** Sends a row; engine.mutate by default, left out of the app's undo. */
		readonly send: (id: string, data: string) => Promise<unknown> = (id, data) =>
			engine.mutate(
				ws,
				ROWS[target.kind].entity,
				id,
				{ [ROWS[target.kind].field]: target.id, data, deleted_at: null },
				{ undoable: false }
			)
	) {
		this.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
			if (origin === FROM_ROWS || this.#closed) return;
			this.#pending.push(update);
			// The Markdown view writes through a copy, which has a client of its own.
			for (const { id } of Y.decodeUpdate(update).structs) this.clients.add(id.client);
			this.onchange?.(true);
			clearTimeout(this.#timer);
			this.#timer = setTimeout(() => void this.flush(), SEND_EVERY);
		});
		if (typeof window !== 'undefined') {
			window.addEventListener('pagehide', this.#leaving);
			document.addEventListener('visibilitychange', this.#leaving);
		}
	}

	get fragment(): Y.XmlFragment {
		return this.ydoc.getXmlFragment(FRAGMENT);
	}

	get id(): string {
		return this.target.id;
	}

	/**
	 * Applies the rows not applied yet: this device's own are skipped. However
	 * many come at once, they go in as one, or words lost by them would come out
	 * a letter at a time.
	 */
	sync(rows: Row[]) {
		const fresh = docRows(rows.filter((r) => !this.applied.has(r.id)));
		if (!fresh.length) return;
		// A new document has nothing to lose.
		const first = !this.applied.size && !this.clients.size;
		for (const r of fresh) this.applied.add(r.id);
		let dropped: Dropped[] = [];
		if (first) putIn(this.ydoc, fresh, FROM_ROWS);
		else dropped = this.#receive(fresh);
		if (!first) this.onchange?.(false);
		const ours = dropped.filter((d) => this.clients.has(d.client));
		if (ours.length) this.onlost?.(ours);
	}
	#receive(rows: DocRow[]): Dropped[] {
		const update = merged(rows);
		try {
			return update ? receive(this.ydoc, update, FROM_ROWS) : [];
		} catch (err) {
			console.warn('Preston: the rows of a document could not be read together:', err);
			putIn(this.ydoc, rows, FROM_ROWS);
			return [];
		}
	}

	/** Sends what has been typed since the last row, as one row. */
	async flush() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		if (!this.#pending.length) return;
		const update = this.#pending.length === 1 ? this.#pending[0] : Y.mergeUpdates(this.#pending);
		this.#pending = [];
		const id = uuid();
		this.applied.add(id);
		this.onsend?.(id);
		await this.send(id, toBase64(update));
	}

	/** Sends what is left and lets the document go. */
	async close() {
		if (typeof window !== 'undefined') {
			window.removeEventListener('pagehide', this.#leaving);
			document.removeEventListener('visibilitychange', this.#leaving);
		}
		await this.flush();
		this.#closed = true;
		this.ydoc.destroy();
	}

	/**
	 * Lets the document go without sending what is left, which builds on
	 * typing the server refused and would be refused too: it goes to Recovered
	 * text with the rest.
	 */
	discard() {
		clearTimeout(this.#timer);
		if (this.#pending.length) {
			const left = toBase64(Y.mergeUpdates(this.#pending));
			const user = engine.user ?? '';
			void keepTyping(user, this.ws, this.target, left, engine.replica(this.ws))
				.then(() => import('../recovered/read'))
				.then((m) => m.readFresh(user))
				.catch((err) => console.warn('Preston: typing not read into Recovered text yet:', err));
		}
		this.#pending = [];
		void this.close();
	}
}

/** How often this device says where its cursor is, at most, in milliseconds. */
const SAY_EVERY = 100;

/**
 * Who has a live document open, and where their cursors are: a Yjs
 * awareness, told to the other devices over the socket. The server stamps
 * each state with its sender's user ID (state.user.id), so that is what
 * says who someone is, not anything a device claims.
 */
export class DocPresence {
	readonly awareness: Awareness;
	#channel: { say: (update: string) => void; leave: () => void };
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(ws: string, doc: LiveDoc) {
		this.awareness = new Awareness(doc.ydoc);
		this.#channel = engine.presence(
			ws,
			`${doc.target.kind}:${doc.target.id}`,
			(update) => applyAwarenessUpdate(this.awareness, fromBase64(update), 'remote'),
			() => this.#say()
		);
		this.awareness.on('update', (_: unknown, origin: unknown) => {
			if (origin === 'remote' || this.#timer) return;
			this.#timer = setTimeout(() => {
				this.#timer = undefined;
				this.#say();
			}, SAY_EVERY);
		});
		this.#say();
	}

	#say() {
		const me = this.awareness.clientID;
		if (this.awareness.getStates().has(me))
			this.#channel.say(toBase64(encodeAwarenessUpdate(this.awareness, [me])));
	}

	/** The user IDs of everyone else who has the document open. */
	others(): string[] {
		const out = new Set<string>();
		for (const [client, state] of this.awareness.getStates()) {
			const id = (state.user as { id?: unknown } | undefined)?.id;
			if (client !== this.awareness.clientID && typeof id === 'string') out.add(id);
		}
		return [...out];
	}

	/** Says this device has left, and stops. */
	close() {
		clearTimeout(this.#timer);
		const me = this.awareness.clientID;
		removeAwarenessStates(this.awareness, [me], 'local');
		this.#channel.say(toBase64(encodeAwarenessUpdate(this.awareness, [me])));
		this.#channel.leave();
		this.awareness.destroy();
	}
}
