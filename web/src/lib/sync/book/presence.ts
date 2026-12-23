// Who else has the book open, and where their cursors are: one Yjs awareness
// for the whole project, since a page of two hundred scenes cannot join two
// hundred rooms. The server stamps each state with its sender's user ID, so
// that says who someone is, and nothing a device claims about itself does. It
// passes on only `book`, a cursor in a section the server has.
import * as Y from 'yjs';
import {
	applyAwarenessUpdate,
	Awareness,
	encodeAwarenessUpdate,
	removeAwarenessStates
} from 'y-protocols/awareness';
import type { Peer, PeerCursor } from '../../manuscript/source';
import { PALETTE } from '../../theme/palette';
import { fromBase64, toBase64 } from '../docs';
import { engine } from '../engine.svelte';

/** How often this device says where its cursor is, at most, in milliseconds. */
const SAY_EVERY = 100;
/** Longer than any place in a document is: a state from elsewhere may be anything. */
const LONGEST = 2000;

/** Someone's color: the same on every device. */
export function colorOf(userId: string): string {
	let n = 0;
	for (const c of userId) n = (n * 31 + c.codePointAt(0)!) >>> 0;
	return PALETTE[n % PALETTE.length];
}

function cursorIn(state: Record<string, unknown>): PeerCursor | null {
	const c = state.book as Partial<PeerCursor> | null | undefined;
	if (!c || typeof c !== 'object' || typeof c.sectionId !== 'string') return null;
	if (JSON.stringify(c).length > LONGEST) return null;
	return { sectionId: c.sectionId, anchor: c.anchor, head: c.head };
}

export class BookPresence {
	#doc = new Y.Doc();
	#awareness = new Awareness(this.#doc);
	#channel: { say: (update: string) => void; leave: () => void };
	#timer: ReturnType<typeof setTimeout> | undefined;
	#cursor = 'null';

	constructor(
		ws: string,
		projectId: string,
		readonly nameOf: (userId: string) => string | undefined,
		changed: () => void
	) {
		this.#awareness.setLocalState({ book: null });
		this.#channel = engine.presence(
			ws,
			`project:${projectId}`,
			(update) => {
				try {
					applyAwarenessUpdate(this.#awareness, fromBase64(update), 'remote');
				} catch (err) {
					console.warn('Preston: who else is here could not be read:', err);
				}
			},
			() => this.#say()
		);
		// Awareness renews itself every fifteen seconds, which is an update and no change.
		this.#awareness.on('update', (_: unknown, origin: unknown) => {
			if (origin === 'remote' || origin === 'timeout' || this.#timer) return;
			this.#timer = setTimeout(() => {
				this.#timer = undefined;
				this.#say();
			}, SAY_EVERY);
		});
		this.#awareness.on('change', (_: unknown, origin: unknown) => {
			if (origin !== 'local') changed();
		});
		this.#say();
	}

	/** Says it again: the server had to be sent the section the cursor is in first. */
	again() {
		if (this.#cursor !== 'null') this.#say();
	}
	#say() {
		const me = this.#awareness.clientID;
		if (this.#awareness.getStates().has(me))
			this.#channel.say(toBase64(encodeAwarenessUpdate(this.#awareness, [me])));
	}

	setCursor(cursor: PeerCursor | null) {
		const now = JSON.stringify(cursor);
		if (now === this.#cursor) return;
		this.#cursor = now;
		this.#awareness.setLocalState({ book: cursor });
	}

	/** Everyone else, each window by itself. One the server has not named is left out. */
	peers(): Peer[] {
		const out: Peer[] = [];
		for (const [client, state] of this.#awareness.getStates()) {
			if (client === this.#awareness.clientID) continue;
			const id = (state.user as { id?: unknown } | undefined)?.id;
			if (typeof id !== 'string') continue;
			out.push({
				id: String(client),
				userId: id,
				name: this.nameOf(id) ?? 'Someone',
				color: colorOf(id),
				cursor: cursorIn(state)
			});
		}
		return out;
	}

	close() {
		clearTimeout(this.#timer);
		const me = this.#awareness.clientID;
		removeAwarenessStates(this.#awareness, [me], 'local');
		clearTimeout(this.#timer);
		this.#channel.say(toBase64(encodeAwarenessUpdate(this.#awareness, [me])));
		this.#channel.leave();
		this.#awareness.destroy();
		this.#doc.destroy();
	}
}
