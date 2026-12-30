// Finds the words of this device's that lost their place on a note: someone
// else deleted the line they were in, or put the note in the trash, without
// having seen them. A note open in an editor says so itself as the rows
// come in (LiveDoc); any other that was typed on here is held against the record
// made of it then (written.ts), for as long as notes are on the screen.
/* eslint-disable svelte/prefer-svelte-reactivity -- plain on purpose: nothing here is drawn */
import { untrack } from 'svelte';
import * as Y from 'yjs';
import { loseWords, type LostWords } from '../recovered/lose';
import {
	forgetWritten,
	isOld,
	keepWritten,
	lacksClient,
	lostSince,
	recordOf,
	wordsUnheard
} from './written';
import { local, type Written } from './db';
import { isFrom } from './deviceClock';
import { isLocked } from '../noteLock';
import { mayEdit } from '../subnotebookRole';
import { uuid } from '../uuid';
import { docRows, putIn, toBase64, type DocRow } from './docRows';
import type { LiveDoc } from './docs';
import { engine } from './engine.svelte';
import { isAnothers } from '../owner';
import type { Dropped } from './lost';

/** How long after the last typing a note is recorded as last seen here. */
const RECORD_AFTER = 3000;
/** How long rows have to have been with the server before others are taken to have them. */
const HEARD_AFTER = 5000;

const lose = (ws: string, id: string, dropped: Dropped[], why: LostWords['why']) =>
	loseWords(...dropped.map(({ key, text }) => ({ ws, note: id, key, text, why })));

/** One notebook's notes. */
class NotesIn {
	/** Notes open in an editor here. */
	readonly open = new Map<string, LiveDoc>();
	/** Of every note typed on here. Read from the device by the time `ready` is over. */
	readonly records = new Map<string, Written>();
	readonly ready: Promise<void>;
	/** Rows made here that others may not have had yet, by note. */
	readonly unheard = new Map<string, Set<string>>();
	/** Of those, the ones in the trash that have been seen to. */
	#trashed = new Set<string>();

	constructor(readonly ws: string) {
		this.ready = this.#read();
		// For as long as the app is open, whether notes are on the screen or not.
		void this.ready.then(() =>
			$effect.root(() => {
				$effect(() => {
					if (engine.state !== 'synced' || engine.pending) return;
					const timer = setTimeout(() => this.heard(), HEARD_AFTER);
					return () => clearTimeout(timer);
				});
			})
		);
	}

	async #read() {
		try {
			// Typed before a reload and not sent yet: nobody else has had it.
			for (const { ws, op } of await engine.unsent())
				if (ws === this.ws && op.entity === 'note_update')
					this.sent(String(op.fields.note_id), op.id);
			for (const record of await local.written.where('ws').equals(this.ws).toArray())
				this.records.set(record.note, record);
		} catch (err) {
			console.warn('Preston: records of what was written here could not be read:', err);
		}
	}

	/** Everyone has what was sent, once it has been with the server a while. */
	heard() {
		// A note put in the trash before then had not had it.
		if (this.unheard.size) this.follow();
		this.unheard.clear();
	}

	sent(note: string, row: string) {
		let rows = this.unheard.get(note);
		if (!rows) this.unheard.set(note, (rows = new Set()));
		rows.add(row);
	}

	#rows(note: string): DocRow[] {
		return docRows(engine.replica(this.ws)?.noteUpdates(note) ?? []);
	}

	/** Holds one note's record against what has come since, says what was lost, and records it as it is. */
	check(note: string) {
		const record = this.records.get(note);
		if (!record) return;
		const rows = this.#rows(note);
		const seen = new Set(record.rows);
		if (rows.every((r) => seen.has(r.id))) return;
		const doc = this.open.get(note);
		const send = (update: Uint8Array) => {
			if (doc) return doc.moved(update);
			const id = uuid();
			for (const { id } of Y.decodeUpdate(update).structs) record.clients.push(id.client);
			this.sent(note, id);
			const fields = { note_id: note, data: toBase64(update), deleted_at: null };
			void engine.mutate(this.ws, 'note_update', id, fields, { undoable: false });
		};
		const dropped = lostSince(record, rows, doc || this.#mayWrite(note) ? send : undefined);
		if (doc) this.record(doc);
		else this.recordRows(note);
		lose(this.ws, note, dropped, 'text-removed');
	}

	#mayWrite(id: string): boolean {
		const note = engine.replica(this.ws)?.note(id);
		return !!note && !note.deletedAt && !isLocked(note) && mayEdit(this.ws, note.subnotebookId);
	}

	/** Records a note that is open as it is now, unless it is no longer here. */
	record(doc: LiveDoc) {
		if (engine.replica(this.ws)?.gone.has(doc.id)) return;
		this.#keep(recordOf(this.ws, doc, this.records.get(doc.id)));
	}
	/** Records that these Yjs clients typed on a note here that has closed since. */
	typedOn(note: string, clients: ReadonlySet<number>) {
		this.check(note);
		const before = this.records.get(note);
		const all = [...new Set([...(before?.clients ?? []), ...clients])];
		const blank = { ws: this.ws, note, state: new Uint8Array(), rows: [] };
		this.records.set(note, { ...(before ?? blank), clients: all, at: Date.now() });
		this.recordRows(note);
	}
	/** Records a note as its rows have it, when it is not open or its typing was refused. */
	recordRows(note: string, rows = this.#rows(note)) {
		const before = this.records.get(note);
		if (!before) return;
		const ydoc = new Y.Doc();
		putIn(ydoc, rows, null);
		const applied = new Set(rows.map((r) => r.id));
		const record = recordOf(this.ws, { id: note, ydoc, applied, clients: new Set() }, before);
		ydoc.destroy();
		// It was last typed on when it was.
		this.#keep({ ...record, at: before.at });
	}
	#keep(record: Written) {
		this.records.set(record.note, record);
		if (!isAnothers(engine.user)) void keepWritten([record]);
	}

	/** Takes what changed in the notebook: the notes typed on here that are not open, and the trash. */
	follow() {
		const replica = engine.replica(this.ws);
		if (!replica) return;
		for (const [note, record] of [...this.records]) {
			if (this.open.has(note)) continue;
			// Moved out of sight, or deleted for good: the engine kept what was not sent.
			const away = engine.hasCopy(this.ws) && !replica.get('note', note);
			if (!away) this.check(note);
			if (!away && !isOld(record)) continue;
			this.records.delete(note);
			void forgetWritten(this.ws, [note]);
		}
		for (const [note, ours] of this.unheard) {
			const row = replica.get('note', note);
			if (!row && engine.hasCopy(this.ws)) this.unheard.delete(note);
			if (!row?.values.deleted_at) this.#trashed.delete(note);
			else if (!this.#trashed.has(note)) {
				this.#trashed.add(note);
				// By this device: whoever did it saw what was there.
				if (isFrom(row.clocks.deleted_at, engine.device)) continue;
				lose(this.ws, note, wordsUnheard(this.#rows(note), ours), 'note-removed');
			}
		}
	}
}

const notebooks = new Map<string, NotesIn>();
/** What is known of a notebook's notes, for whoever is signed in. */
export function notesIn(ws: string): NotesIn {
	const key = `${engine.user}/${ws}`;
	let notes = notebooks.get(key);
	if (!notes) notebooks.set(key, (notes = new NotesIn(ws)));
	return notes;
}

/** Watches a notebook's notes for lost words until the function returned is called. */
export function followNotes(ws: string): () => void {
	const notes = notesIn(ws);
	let stopped = false;
	let stop = () => {};
	void notes.ready.then(() => {
		if (stopped) return;
		stop = $effect.root(() => {
			$effect(() => {
				// Every query of the replica hears of every change to it.
				void engine.replica(ws)?.subnotebooks();
				untrack(() => notes.follow());
			});
		});
	});
	return () => {
		stopped = true;
		stop();
	};
}

/**
 * Watches one note's document while an editor has it open. Call the function
 * returned before the document closes, and say if its typing was refused.
 */
export function watchNote(ws: string, doc: LiveDoc): (refused?: boolean) => void {
	const notes = notesIn(ws);
	const { id, clients } = doc;
	let timer: ReturnType<typeof setTimeout> | undefined;
	/** Its record is still being read, or it is watched, or its editor has gone. */
	let at: 'reading' | 'watching' | 'closed' = 'reading';
	let typed = false;
	notes.open.set(id, doc);
	doc.tends = true;
	const record = () => {
		clearTimeout(timer);
		timer = undefined;
		notes.record(doc);
	};
	doc.onsend = (row) => notes.sent(id, row);
	doc.onlost = (dropped) => lose(ws, id, dropped, 'text-removed');
	doc.onchange = (here) => {
		typed ||= here;
		if (at !== 'watching') return;
		const had = notes.records.get(id);
		// The first time at once, on each visit: were the app closed before the rest,
		// whose words these are is known.
		if (here && lacksClient(had, clients)) return record();
		if (!had) return;
		timer ??= setTimeout(record, RECORD_AFTER);
	};
	void notes.ready.then(() => {
		if (at === 'closed') return;
		at = 'watching';
		for (const c of notes.records.get(id)?.clients ?? []) doc.clients.add(c);
		notes.check(id);
		if (typed) record();
	});
	return (refused = false) => {
		const was = at;
		at = 'closed';
		doc.onlost = doc.onchange = undefined;
		if (notes.open.get(id) === doc) notes.open.delete(id);
		clearTimeout(timer);
		if (refused) notes.recordRows(id);
		// Closed before its record was read: that is held against the rows first, as any other's is.
		else if (was === 'reading') void (typed && notes.ready.then(() => notes.typedOn(id, clients)));
		else if (timer !== undefined || typed) notes.record(doc);
	};
}
