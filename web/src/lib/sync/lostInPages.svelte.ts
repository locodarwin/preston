// Finds the words of this device's that lost their place on a page: someone
// else deleted the line they were in, or put the page in the trash, without
// having seen them. A page open in an editor says so itself as the rows
// come in (LiveDoc); any other that was typed on here is held against the note
// made of it then (written.ts), for as long as pages are on the screen.
/* eslint-disable svelte/prefer-svelte-reactivity -- plain on purpose: nothing here is drawn */
import { untrack } from 'svelte';
import * as Y from 'yjs';
import { loseWords, type LostWords } from '../recovered/lose';
import {
	forgetWritten,
	isOld,
	keepWritten,
	lacksWriter,
	lostSince,
	noteOf,
	wordsUnheard
} from './written';
import { local, type Written } from './db';
import { docRows, putIn, type DocRow } from './docRows';
import type { LiveDoc } from './docs';
import { engine } from './engine.svelte';
import type { Dropped } from './lost';

/** How long after the last typing a page is noted as last seen here. */
const NOTE_AFTER = 3000;
/** How long rows have to have been with the server before others are taken to have them. */
const HEARD_AFTER = 5000;

const lose = (ws: string, id: string, dropped: Dropped[], why: LostWords['why']) =>
	loseWords(...dropped.map(({ key, text }) => ({ ws, page: id, key, text, why })));

/** One library's pages. */
class PagesIn {
	/** Pages open in an editor here. */
	readonly open = new Map<string, LiveDoc>();
	/** Of every page typed on here. Read from the device by the time `ready` is over. */
	readonly notes = new Map<string, Written>();
	readonly ready: Promise<void>;
	/** Rows made here that others may not have had yet, by page. */
	readonly unheard = new Map<string, Set<string>>();
	/** Of those, the ones in the trash that have been seen to. */
	#trashed = new Set<string>();

	constructor(readonly ws: string) {
		this.ready = this.#read();
		// For as long as the app is open, whether pages are on the screen or not.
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
				if (ws === this.ws && op.entity === 'page_update')
					this.sent(String(op.fields.page_id), op.id);
			for (const note of await local.written.where('ws').equals(this.ws).toArray())
				this.notes.set(note.page, note);
		} catch (err) {
			console.warn('Preston: notes of what was written here could not be read:', err);
		}
	}

	/** Everyone has what was sent, once it has been with the server a while. */
	heard() {
		// A page put in the trash before then had not had it.
		if (this.unheard.size) this.follow();
		this.unheard.clear();
	}

	sent(page: string, row: string) {
		let rows = this.unheard.get(page);
		if (!rows) this.unheard.set(page, (rows = new Set()));
		rows.add(row);
	}

	#rows(page: string): DocRow[] {
		return docRows(engine.replica(this.ws)?.pageUpdates(page) ?? []);
	}

	/** Holds one page's note against what has come since, says what was lost, and notes it as it is. */
	check(page: string) {
		const note = this.notes.get(page);
		if (!note) return;
		const rows = this.#rows(page);
		const seen = new Set(note.rows);
		if (rows.every((r) => seen.has(r.id))) return;
		const dropped = lostSince(note, rows);
		const doc = this.open.get(page);
		if (doc) this.note(doc);
		else this.noteRows(page, rows);
		lose(this.ws, page, dropped, 'text-removed');
	}

	/** Notes a page that is open as it is now, unless it is no longer here. */
	note(doc: LiveDoc) {
		if (engine.replica(this.ws)?.gone.has(doc.id)) return;
		this.#keep(noteOf(this.ws, doc, this.notes.get(doc.id)));
	}
	/** Notes that these Yjs clients typed on a page here that has closed since. */
	typedOn(page: string, clients: ReadonlySet<number>) {
		this.check(page);
		const before = this.notes.get(page);
		const all = [...new Set([...(before?.clients ?? []), ...clients])];
		const blank = { ws: this.ws, page, state: new Uint8Array(), rows: [] };
		this.notes.set(page, { ...(before ?? blank), clients: all, at: Date.now() });
		this.noteRows(page);
	}
	/** Notes a page as its rows have it, when it is not open or its typing was refused. */
	noteRows(page: string, rows = this.#rows(page)) {
		const before = this.notes.get(page);
		if (!before) return;
		const ydoc = new Y.Doc();
		putIn(ydoc, rows, null);
		const applied = new Set(rows.map((r) => r.id));
		const note = noteOf(this.ws, { id: page, ydoc, applied, clients: new Set() }, before);
		ydoc.destroy();
		// It was last typed on when it was.
		this.#keep({ ...note, at: before.at });
	}
	#keep(note: Written) {
		this.notes.set(note.page, note);
		void keepWritten([note]);
	}

	/** Takes what changed in the library: the pages typed on here that are not open, and the trash. */
	follow() {
		const replica = engine.replica(this.ws);
		if (!replica) return;
		for (const [page, note] of [...this.notes]) {
			if (this.open.has(page)) continue;
			// Moved out of sight, or deleted for good: the engine kept what was not sent.
			const away = engine.hasCopy(this.ws) && !replica.get('page', page);
			if (!away) this.check(page);
			if (!away && !isOld(note)) continue;
			this.notes.delete(page);
			void forgetWritten(this.ws, [page]);
		}
		for (const [page, ours] of this.unheard) {
			const row = replica.get('page', page);
			if (!row && engine.hasCopy(this.ws)) this.unheard.delete(page);
			if (!row?.values.deleted_at) this.#trashed.delete(page);
			else if (!this.#trashed.has(page)) {
				this.#trashed.add(page);
				// By this device: whoever did it saw what was there.
				if (row.clocks.deleted_at?.endsWith(`-${replica.clock.node}`)) continue;
				lose(this.ws, page, wordsUnheard(this.#rows(page), ours), 'page-removed');
			}
		}
	}
}

const libraries = new Map<string, PagesIn>();
/** What is known of a library's pages, for whoever is signed in. */
export function pagesIn(ws: string): PagesIn {
	const key = `${engine.user}/${ws}`;
	let pages = libraries.get(key);
	if (!pages) libraries.set(key, (pages = new PagesIn(ws)));
	return pages;
}

/** Watches a library's pages for lost words until the function returned is called. */
export function followPages(ws: string): () => void {
	const pages = pagesIn(ws);
	let stopped = false;
	let stop = () => {};
	void pages.ready.then(() => {
		if (stopped) return;
		stop = $effect.root(() => {
			$effect(() => {
				// Every query of the replica hears of every change to it.
				void engine.replica(ws)?.projects();
				untrack(() => pages.follow());
			});
		});
	});
	return () => {
		stopped = true;
		stop();
	};
}

/**
 * Watches one page's document while an editor has it open. Call the function
 * returned before the document closes, and say if its typing was refused.
 */
export function watchPage(ws: string, doc: LiveDoc): (refused?: boolean) => void {
	const pages = pagesIn(ws);
	const { id, clients } = doc;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let typed = false;
	let ready = false;
	let closed = false;
	pages.open.set(id, doc);
	const note = () => {
		clearTimeout(timer);
		timer = undefined;
		pages.note(doc);
	};
	doc.onsend = (row) => pages.sent(id, row);
	doc.onlost = (dropped) => lose(ws, id, dropped, 'text-removed');
	doc.onchange = (here) => {
		typed ||= here;
		if (!ready) return;
		const had = pages.notes.get(id);
		// The first time at once, on each visit: were the app closed before the rest,
		// whose words these are is known.
		if (here && lacksWriter(had, clients)) return note();
		if (!had) return;
		clearTimeout(timer);
		timer = setTimeout(note, NOTE_AFTER);
	};
	void pages.ready.then(() => {
		if (closed) return;
		ready = true;
		for (const c of pages.notes.get(id)?.clients ?? []) doc.clients.add(c);
		pages.check(id);
		if (typed) note();
	});
	return (refused = false) => {
		closed = true;
		doc.onlost = doc.onchange = undefined;
		if (pages.open.get(id) === doc) pages.open.delete(id);
		clearTimeout(timer);
		if (refused) pages.noteRows(id);
		// Closed before its note was read: that is held against the rows first, as any other's is.
		else if (!ready) void (typed && pages.ready.then(() => pages.typedOn(id, clients)));
		else if (timer !== undefined || typed) pages.note(doc);
	};
}
