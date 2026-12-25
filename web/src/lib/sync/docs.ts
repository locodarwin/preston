// Live documents on the device: a note's body as a Yjs document, built from
// its note_update rows. Edits made here
// go out as new rows, at most one every half second while someone types and
// at once when the editor closes; rows that arrive from elsewhere are
// applied as they come. The server renders the document into the note's body,
// which everything else reads.
import * as Y from 'yjs';
import {
	applyAwarenessUpdate,
	Awareness,
	encodeAwarenessUpdate,
	removeAwarenessStates
} from 'y-protocols/awareness';
import { uuid } from '../uuid';
import { isUnmade, makeNote, saidIn, saysNothing } from './blankNotes';
import { engine } from './engine.svelte';
import { keepTyping } from '../recovered/keep';
import { docRows, fromBase64, merged, putIn, toBase64, type DocRow } from './docRows';
import { docKey, FRAGMENT } from './liveBody';
import { receive, type Dropped, type Ours } from './lost';
import { Steady } from './openTexts';
import { seeTo, type Left } from '../livetext/follow';
import type { Row } from './replica.svelte';

export { editable, FRAGMENT } from './liveBody';
export { fromBase64, toBase64 } from './docRows';

/** Marks updates that came from rows, so they are not sent back. */
export const FROM_ROWS = Symbol('rows');

/** Marks what is written to keep words with their line, which is nobody's typing. */
const MOVED = Symbol('moved');
/** How long somebody has to see to their own words before another device does, in milliseconds. */
const OTHERS_AFTER = 20_000;

export class LiveDoc {
	readonly ydoc = new Y.Doc();
	/** The rows that are in it. */
	readonly applied = new Set<string>();
	/** The Yjs clients that wrote here, on this device: whose words are ours. */
	readonly clients = new Set<number>();
	/** Hears of the words of ours that rows from elsewhere took away (lost.ts). */
	onlost: ((dropped: Dropped[]) => void) | undefined;
	/** Hears that something was written here, or came from elsewhere. */
	onchange: ((typed: boolean) => void) | undefined;
	/** Hears of each row made here. */
	onsend: ((rowId: string) => void) | undefined;
	#pending: Uint8Array[] = [];
	/** A new day's template, which shows here and is in no row yet, and how it reads. */
	#start: { data: string; says: string } | null = null;
	#saving = new Steady(() => void this.flush());
	#closed = false;
	// A page going away (a reload, a closed tab, a phone putting it aside) never
	// reaches the next send, so what was typed goes now: engine.mutate keeps it on
	// the device before it returns.
	#leaving = (e: Event) => {
		if (e.type === 'pagehide' || document.visibilityState === 'hidden') void this.flush();
	};

	constructor(
		readonly ws: string,
		/** The note it is the text of. */
		readonly id: string,
		/** Sends a row; engine.mutate by default, left out of the app's undo. */
		readonly send: (id: string, data: string) => Promise<unknown> = (row, data) =>
			engine.mutate(
				ws,
				'note_update',
				row,
				{ note_id: id, data, deleted_at: null },
				{ undoable: false }
			)
	) {
		this.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
			if (origin === FROM_ROWS || this.#closed) return;
			this.#pending.push(update);
			// The Markdown view writes through a copy, which has a client of its own.
			for (const { id } of Y.decodeUpdate(update).structs) this.clients.add(id.client);
			this.onchange?.(origin !== MOVED);
			this.#saving.typed();
		});
		if (typeof window !== 'undefined') {
			window.addEventListener('pagehide', this.#leaving);
			document.addEventListener('visibilitychange', this.#leaving);
		}
	}

	get fragment(): Y.XmlFragment {
		return this.ydoc.getXmlFragment(FRAGMENT);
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
		if (fresh.some((r) => r.data === this.#start?.data)) this.#start = null;
		let dropped: Dropped[] = [];
		if (first) putIn(this.ydoc, fresh, FROM_ROWS);
		else dropped = this.#receive(fresh);
		if (!first) this.onchange?.(false);
		const ours = dropped.filter((d) => this.clients.has(d.client));
		if (ours.length) this.onlost?.(ours);
	}
	/** What moves with a line that someone else has written again is sent, and is nobody's typing. */
	#ours: Ours = {
		is: (client) => this.clients.has(client),
		send: (update) => {
			for (const { id } of Y.decodeUpdate(update).structs) this.clients.add(id.client);
			this.#pending.push(update);
			this.#saving.typed();
		},
		leave: (left) => {
			if (!this.tends || (!left.fresh.length && !left.strays.length)) return;
			this.#left.push(left);
			this.#seeing ??= setTimeout(
				() => this.seeToOthers(),
				OTHERS_AFTER + Math.random() * OTHERS_AFTER
			);
		}
	};
	/** Whether words of people who are away are seen to here: in an editor that may write. */
	tends = false;
	#left: Left[] = [];
	#seeing: ReturnType<typeof setTimeout> | undefined;
	/** Keeps the words of others with their line where they haven't themselves (livetext/follow.ts). */
	seeToOthers() {
		clearTimeout(this.#seeing);
		this.#seeing = undefined;
		const left = this.#left;
		this.#left = [];
		if (left.length && !this.#closed) this.ydoc.transact(() => seeTo(this.fragment, left), MOVED);
	}
	/** Puts in what kept our words with their line while the note was closed. */
	moved(update: Uint8Array) {
		Y.applyUpdate(this.ydoc, update, MOVED);
	}
	#receive(rows: DocRow[]): Dropped[] {
		const update = merged(rows);
		try {
			return update ? receive(this.ydoc, update, FROM_ROWS, this.#ours) : [];
		} catch (err) {
			console.warn('Preston: the rows of a document could not be read together:', err);
			putIn(this.ydoc, rows, FROM_ROWS);
			return [];
		}
	}

	/**
	 * Shows what a new day starts with (daily/start.ts), unless the note says something. It is
	 * nobody's typing, and is a row of the note only once something else is put in it.
	 */
	begin(data: string) {
		if (!saysNothing(this.ydoc)) return;
		Y.applyUpdate(this.ydoc, fromBase64(data), FROM_ROWS);
		this.#start = { data, says: saidIn(this.fragment) };
	}

	/** Whether nothing has been typed in it, nor come from the note's rows: what it began with is all there is. */
	get isOnlyBegun(): boolean {
		return !this.#pending.length && (!!this.#start || !this.applied.size);
	}
	/** What it began with, until that is in the note. */
	get begun(): string | null {
		return this.#start?.data ?? null;
	}

	/** Puts in what a person wrote here without the editor (plainDoc.ts), as typing. */
	write(data: string) {
		Y.applyUpdate(this.ydoc, fromBase64(data));
	}

	/**
	 * Sends what has been typed since the last row, as one row. A note that isn't
	 * made yet is made first, once its text says something: until then all of it
	 * stays here.
	 */
	async flush() {
		this.#saving.stop();
		if (!this.#pending.length) return;
		if (isUnmade(this.id)) {
			if (saysNothing(this.ydoc) || saidIn(this.fragment) === this.#start?.says) return;
			makeNote(this.id);
		}
		this.#sendStart();
		const update = this.#pending.length === 1 ? this.#pending[0] : Y.mergeUpdates(this.#pending);
		this.#pending = [];
		const id = uuid();
		this.applied.add(id);
		this.onsend?.(id);
		await this.send(id, toBase64(update));
	}

	/** What is typed builds on the template's text, so that goes first, unless it is there by now. */
	#sendStart() {
		const data = this.#start?.data;
		this.#start = null;
		if (
			!data ||
			engine
				.replica(this.ws)
				?.noteUpdates(this.id)
				.some((r) => r.values.data === data)
		)
			return;
		const id = uuid();
		this.applied.add(id);
		this.onsend?.(id);
		void this.send(id, data);
	}

	/** Sends what is left and lets the document go. */
	async close() {
		if (typeof window !== 'undefined') {
			window.removeEventListener('pagehide', this.#leaving);
			document.removeEventListener('visibilitychange', this.#leaving);
		}
		clearTimeout(this.#seeing);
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
		this.#saving.stop();
		if (this.#pending.length) {
			const left = toBase64(Y.mergeUpdates(this.#pending));
			const user = engine.user ?? '';
			void keepTyping(user, this.ws, this.id, left, engine.replica(this.ws))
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
			docKey(doc.id),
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
