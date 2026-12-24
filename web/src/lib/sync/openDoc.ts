// A note's document for one editor of it. Two of them side by side have the same document,
// and so what is typed in one is in the other at once, and neither takes the other's words
// for someone else's: with a document each, words deleted in one while they were typed on in
// the other would go to Recovered text as lost. To others the two are one person, with the
// cursor of whichever is being written in.
import type { Awareness } from 'y-protocols/awareness';
import { DocPresence, LiveDoc } from './docs';
import { watchNote } from './lostInNotes.svelte';
import type { Row } from './replica.svelte';

interface Shared {
	doc: LiveDoc;
	presence: DocPresence;
	unwatch: (refused?: boolean) => void;
	users: number;
	/** Whose cursor it is that others see. */
	holder: object | null;
}
const shared = new Map<string, Shared>();

export interface OpenDoc {
	readonly doc: LiveDoc;
	readonly presence: DocPresence;
	/** The presence as this editor has it: only the one that set the cursor sees it, and takes it away. */
	readonly awareness: Awareness;
	/** The editor is gone. The document closes with the last, and at once when its typing was refused. */
	leave(refused?: boolean): void;
}

export function openDoc(ws: string, id: string, rows: Row[], begin?: string | null): OpenDoc {
	const key = `${ws} ${id}`;
	let it = shared.get(key);
	if (it) it.doc.sync(rows);
	else {
		const doc = new LiveDoc(ws, id);
		doc.sync(rows);
		if (begin) doc.begin(begin);
		const unwatch = watchNote(ws, doc);
		it = { doc, unwatch, presence: new DocPresence(ws, doc), users: 0, holder: null };
		shared.set(key, it);
	}
	const { doc, presence, unwatch } = it;
	const mine = it;
	mine.users++;
	const all = presence.awareness;
	const awareness = Object.create(all) as Awareness;
	awareness.getLocalState = () => {
		const state = all.getLocalState();
		return state && mine.holder !== awareness ? { ...state, cursor: null } : state;
	};
	awareness.setLocalStateField = (field, value) => {
		if (field === 'cursor') {
			if (value === null && mine.holder !== awareness) return;
			mine.holder = value === null ? null : awareness;
		}
		all.setLocalStateField(field, value);
	};
	let left = false;
	return {
		doc,
		presence,
		awareness,
		leave(refused = false) {
			if (left) return;
			left = true;
			mine.users--;
			// Closed already, by the other one whose typing was refused.
			if (shared.get(key) !== mine) return;
			if (mine.users && !refused) {
				awareness.setLocalStateField('cursor', null);
				void doc.flush();
				return;
			}
			shared.delete(key);
			presence.close();
			unwatch(refused);
			if (refused) doc.discard();
			else void doc.close();
		}
	};
}
