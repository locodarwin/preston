// A project's book as the manuscript editor reads and writes it
// (manuscript/source.ts), over the sync engine. Its sections are the
// project's rows and each section's text is a Yjs document made of its
// section_update rows, held in book/sectionDoc.ts for as long as the book is
// open. A change here is in the replica and kept on the device before the call
// that made it returns; what comes from elsewhere is taken as the replica
// changes. Svelte only watches: nothing here is drawn.
/* eslint-disable svelte/prefer-svelte-reactivity -- plain on purpose: subscribe() is what tells */
import { untrack } from 'svelte';
import { plainText } from '../book/words';
import type {
	BookSource,
	NewSection,
	Peer,
	PeerCursor,
	SectionPlace,
	SectionRow,
	SourceEvent
} from '../manuscript/source';
import type { Dropped } from '../manuscript/lost';
import { keepTyping } from '../recovered/keep';
import { session } from '../session.svelte';
import { uuid } from '../uuid';
import { BookPresence } from './book/presence';
import { SectionDoc } from './book/sectionDoc';
import {
	forgetWritten,
	isOld,
	keepWritten,
	lacksWriter,
	lostSince,
	noteOf,
	wordsUnheard,
	writtenIn
} from './book/written';
import { deleteSection, moveSection, restoreSection, updateSection } from './data';
import type { Written } from './db';
import { docRows, type DocRow } from './docRows';
import { resetsOf } from './docResets.svelte';
import { engine } from './engine.svelte';
import type { Section } from './entities';
import { openBook } from './openBooks.svelte';
import type { Replica } from './replica.svelte';
import { keyBetween } from './sortkey';

/** How long typing gathers before it is saved, in milliseconds. */
const SAVE_EVERY = 500;
/** How long after the last typing a section is noted as last seen here (book/written.ts). */
const NOTE_AFTER = 3000;
/** How long rows have to have been with the server before others are taken to have them. */
const HEARD_AFTER = 5000;
/** How many sections' documents are made at once when they turn up while the book is open. */
const AT_ONCE = 20;
/** How long reading documents goes on before the page gets a turn, in milliseconds. */
const SLICE = 12;

export interface BookOptions {
	/** Shows this one section, which is in the trash, with what went there with it: to read. */
	trashed?: string;
	/** Edits could not be kept on this device. They are tried again. */
	onfail?: (error: unknown) => void;
}

const rowOf = (s: Section): SectionRow => ({
	id: s.id,
	parentId: s.parentId,
	kind: s.kind,
	role: s.role,
	title: s.title,
	numbered: s.numbered,
	included: s.included,
	sortKey: s.sortKey
});

/** A key between two siblings'. Two devices can give two sections one key; between those is after them. */
function keyIn({ before, after }: SectionPlace): string {
	return before !== null && after !== null && before >= after
		? keyBetween(before, null)
		: keyBetween(before, after);
}

export class ProjectBook implements BookSource {
	#docs = new Map<string, SectionDoc>();
	#rows: SectionRow[] = [];
	#shape = '';
	#listeners = new Set<(e: SourceEvent) => void>();
	#presence: BookPresence | null = null;
	#together = false;
	#saveTimer: ReturnType<typeof setTimeout> | undefined;
	#noteTimer: ReturnType<typeof setTimeout> | undefined;
	/** Sections typed in since they were last noted. */
	#typedIn = new Set<string>();
	#notes = new Map<string, Written>();
	/** Whether those from before the book opened have been read (findLost). */
	#notesRead = false;
	/** Rows made here that others may not have had yet, by section. */
	#unheard = new Map<string, Set<string>>();
	/** Sections in the trash, so far as this book has taken note of it. */
	#trashed = new Set<string>();
	#resets = new Map<string, number>();
	/** What Replica.sectionMark said when a document last had all its section's rows. */
	#seen = new WeakMap<SectionDoc, number>();
	#readOnly = false;
	#language = 'en-US';
	#closed = false;
	#ends: (() => void)[] = [];

	constructor(
		readonly ws: string,
		readonly projectId: string,
		readonly options: BookOptions = {}
	) {
		this.#look();
		this.#noteTrashed();
		this.#ends.push(
			openBook(this),
			$effect.root(() => {
				$effect(() => {
					// Every query of the replica hears of every change to it.
					void this.#replica?.sections(this.projectId);
					for (const id of this.#docs.keys()) resetsOf(`section:${id}`);
					untrack(() => this.follow());
				});
				$effect(() => {
					if (engine.state !== 'synced' || engine.pending) return;
					this.#presence?.again();
					// Everyone has what was sent, once it has been with the server a while.
					const timer = setTimeout(() => this.#unheard.clear(), HEARD_AFTER);
					return () => clearTimeout(timer);
				});
			})
		);
		if (!options.trashed) {
			session.loadMembers(ws);
			this.#presence = new BookPresence(
				ws,
				projectId,
				(id) => session.members(ws).find((m) => m.userId === id)?.name,
				() => this.#tell({ type: 'peers' })
			);
		}
	}

	get #replica(): Replica | undefined {
		return engine.replica(this.ws);
	}
	get language() {
		return this.#language;
	}
	get readOnly() {
		return this.#readOnly || this.#closed;
	}

	subscribe(listener: (e: SourceEvent) => void) {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	}
	#tell(e: SourceEvent) {
		for (const l of [...this.#listeners]) l(e);
	}

	// The sections

	sections(): readonly SectionRow[] {
		return this.#rows;
	}

	/** Reads the project and its sections. True when the outline is not what it was. */
	#look(): boolean {
		const replica = this.#replica;
		const project = replica?.anyProject(this.projectId);
		const { trashed } = this.options;
		this.#language = project?.language || 'en-US';
		this.#readOnly = !project || !!project.archivedAt || !!project.deletedAt || !!trashed;
		if (!replica) return false;
		const rows = (trashed ? this.#inTrash(replica, trashed) : replica.sections(this.projectId)).map(
			rowOf
		);
		// A section's own text changes at every save, and is no change to the outline.
		const shape = JSON.stringify(rows.map((r) => Object.values(r)));
		if (shape === this.#shape) return false;
		this.#shape = shape;
		this.#rows = rows;
		return true;
	}
	#inTrash(replica: Replica, id: string): Section[] {
		const top = replica.section(id);
		if (!top) return [];
		const all = replica.everySection(this.projectId);
		const out = [top];
		// It grows as it is gone through.
		for (const s of out)
			out.push(...all.filter((c) => c.parentId === s.id && c.deletedAt === top.deletedAt));
		return out;
	}

	/** Takes what changed in the library, here or elsewhere. It runs by itself when anything did. */
	follow() {
		const wasReadOnly = this.#readOnly;
		const outline = this.#look();
		const replica = this.#replica;
		if (!replica || this.#closed) return;
		// Documents whose typing the server refused.
		const reset = [...this.#docs.keys()].filter((id) => {
			const n = resetsOf(`section:${id}`);
			const before = this.#resets.get(id) ?? 0;
			this.#resets.set(id, n);
			return n !== before;
		});
		if (outline) {
			this.#watchTrash(replica);
			const missing = this.#rows.filter((r) => !this.#docs.has(r.id));
			// What a split elsewhere made is there by the time its words leave the old place.
			if (missing.length <= AT_ONCE) for (const r of missing) this.#open(r.id);
		}
		const replaced = new Set(reset);
		for (const id of reset) this.#replace(id, true);
		// One change to the page, however many sections it is in.
		this.#tell({ type: 'arriving' });
		const lost: [SectionDoc, Dropped[]][] = [];
		try {
			for (const doc of this.#docs.values()) {
				// A change is nearly always to one section, and a book has hundreds.
				const mark = replica.sectionMark(doc.id);
				if (this.#seen.get(doc) === mark) continue;
				const rows = replica.sectionUpdates(doc.id);
				if (rows.every((r) => doc.applied.has(r.id))) {
					this.#seen.set(doc, mark);
					continue;
				}
				if (doc.standIn) {
					replaced.add(doc.id);
					this.#replace(doc.id, false);
					continue;
				}
				if (doc.isAnother(docRows(rows))) {
					replaced.add(doc.id);
					this.#replace(doc.id, true);
					continue;
				}
				const dropped = doc.receive(docRows(rows));
				this.#seen.set(doc, mark);
				if (dropped.length) lost.push([doc, dropped]);
				if (this.#notes.has(doc.id)) this.#noteSoon(doc.id);
			}
		} finally {
			this.#tell({ type: 'arrived' });
		}
		for (const id of replaced) this.#tell({ type: 'replaced', sectionId: id });
		if (outline) this.#tell({ type: 'sections' });
		for (const [doc, dropped] of lost) this.#lose(doc, dropped);
		if (wasReadOnly !== this.#readOnly) this.#tell({ type: 'readonly' });
	}

	/** After a change made here: seen at once, and not only when Svelte gets to it. */
	#changed() {
		if (this.#look()) this.#tell({ type: 'sections' });
	}

	create(section: NewSection, place: SectionPlace): string {
		const id = uuid();
		this.#docs.set(id, this.#make(id, [], ''));
		this.#keep(
			engine.mutate(
				this.ws,
				'section',
				id,
				{
					project_id: this.projectId,
					parent_id: place.parentId,
					kind: section.kind,
					role: section.role ?? '',
					title: section.title ?? '',
					numbered: section.numbered ?? true,
					included: section.included ?? true,
					sort_key: keyIn(place)
				},
				{ undoable: false }
			)
		);
		this.#changed();
		return id;
	}
	update(id: string, fields: { title?: string; numbered?: boolean; included?: boolean }) {
		this.together(() => {
			this.#keep(updateSection(this.ws, id, fields));
			this.#changed();
		});
	}
	move(id: string, place: SectionPlace) {
		this.together(() => {
			this.#keep(moveSection(this.ws, id, place));
			this.#changed();
		});
	}
	trash(id: string) {
		this.together(() => {
			this.#keep(deleteSection(this.ws, id));
			this.#noteTrashed();
			this.#changed();
		});
	}
	restore(id: string) {
		this.together(() => {
			this.#keep(restoreSection(this.ws, id));
			this.#noteTrashed();
			this.#changed();
		});
	}

	together(change: () => void) {
		if (this.#together) return change();
		this.#together = true;
		const saved = engine.together(
			this.ws,
			() => {
				try {
					change();
				} finally {
					// The words go in the same write, after the sections they are in.
					this.#saveDocs();
					this.#together = false;
				}
			},
			{ undoable: false }
		);
		this.#together = false;
		this.#keep(saved);
	}

	#keep(saving: Promise<unknown>, failed?: () => void) {
		saving.catch((err) => {
			console.warn('Preston: an edit could not be kept on this device:', err);
			failed?.();
			this.options.onfail?.(err);
		});
	}

	// The text

	#make(id: string, rows: DocRow[], text: string): SectionDoc {
		return new SectionDoc(id, rows, text, (doc) => this.#typed(doc));
	}
	#open(id: string): SectionDoc | null {
		const had = this.#docs.get(id);
		if (had) return had;
		const replica = this.#replica;
		const section = replica?.section(id);
		if (!replica || !section) return null;
		const rows = docRows(replica.sectionUpdates(id));
		const doc = this.#make(id, rows, rows.length ? '' : plainText(section.body));
		this.#docs.set(id, doc);
		this.#resets.set(id, resetsOf(`section:${id}`));
		return doc;
	}

	/** Reads documents a little at a time, so the page is never held up by a long book. */
	async load(ids: string[]) {
		let until = performance.now() + SLICE;
		for (const id of ids) {
			if (this.#closed) return;
			this.#open(id);
			if (performance.now() < until) continue;
			await new Promise((r) => setTimeout(r));
			until = performance.now() + SLICE;
		}
	}
	doc(id: string) {
		return this.#docs.get(id)?.ydoc;
	}
	locked(id: string) {
		return this.#docs.get(id)?.standIn ?? false;
	}

	/** Makes a section's document again from its rows, and says so to nobody yet. */
	#replace(id: string, refused: boolean) {
		const old = this.#docs.get(id);
		if (!old) return;
		const left = old.close();
		this.#docs.delete(id);
		this.#open(id);
		// Typed on top of what the server refused, so it would be refused too.
		if (!refused || !left) return;
		const user = engine.user ?? '';
		void keepTyping(user, this.ws, { kind: 'section', id }, left, this.#replica)
			.then(() => import('../recovered/read'))
			.then((m) => m.readFresh(user))
			.catch((err) => console.warn('Preston: typing not read into Recovered text yet:', err));
	}

	#typed(doc: SectionDoc) {
		this.#typedIn.add(doc.id);
		if (this.#together || this.#saveTimer !== undefined) return;
		this.#saveTimer = setTimeout(() => this.save(), SAVE_EVERY);
	}

	/** Saves what was typed, or put back. It is kept on this device by the time this returns. */
	save(restored?: string) {
		clearTimeout(this.#saveTimer);
		this.#saveTimer = undefined;
		if (this.#closed) return;
		const waiting = [...this.#docs.values()].filter((d) => d.waiting);
		if (!waiting.length) return;
		if (waiting.length === 1) this.#saveDocs(restored);
		else this.together(() => this.#saveDocs(restored));
	}
	#saveDocs(restored?: string) {
		for (const doc of this.#docs.values()) {
			if (!doc.waiting) continue;
			const row = uuid();
			const data = doc.take(row);
			if (!data) continue;
			this.#unheardIn(doc.id).add(row);
			this.#keep(
				engine.mutate(
					this.ws,
					'section_update',
					row,
					{ section_id: doc.id, data, deleted_at: null },
					{ undoable: false, restore: doc.id === restored }
				),
				() => {
					if (this.#docs.get(doc.id) !== doc) return;
					doc.putBack(row, data);
					this.#seen.delete(doc);
					this.#typed(doc);
				}
			);
			this.#noteSoon(doc.id);
		}
	}

	// Words that lost their place

	#unheardIn(id: string): Set<string> {
		let rows = this.#unheard.get(id);
		if (!rows) this.#unheard.set(id, (rows = new Set()));
		return rows;
	}
	#lose(
		doc: SectionDoc,
		dropped: Dropped[],
		why: 'text-removed' | 'section-removed' = 'text-removed'
	) {
		for (const d of dropped)
			this.#tell({
				type: 'lost',
				lost: {
					key: d.key,
					sectionId: doc.id,
					text: d.text,
					// Rows say nothing of who wrote them, but this device knows its own.
					author: why === 'section-removed' || doc.clients.has(d.client) ? engine.user : null,
					why
				}
			});
	}

	#noteTrashed() {
		this.#trashed = new Set(
			(this.#replica?.everySection(this.projectId) ?? [])
				.filter((s) => s.deletedAt)
				.map((s) => s.id)
		);
	}
	/** Sections someone else put in the trash with words of ours in them that they had not had. */
	#watchTrash(replica: Replica) {
		const before = this.#trashed;
		this.#noteTrashed();
		for (const id of this.#trashed) {
			const doc = this.#docs.get(id);
			const ours = this.#unheard.get(id);
			if (before.has(id) || !doc || !ours?.size) continue;
			const at = replica.get('section', id)?.clocks.deleted_at ?? '';
			// By this device, from the contents: whoever did it saw what was there.
			if (at.endsWith(`-${replica.clock.node}`)) continue;
			const rows = docRows(replica.sectionUpdates(id));
			this.#lose(doc, wordsUnheard(rows, ours), 'section-removed');
		}
	}

	#noteSoon(id: string) {
		this.#typedIn.add(id);
		// The first time at once, on each visit: were the app closed before the rest,
		// whose words these are is known.
		const doc = this.#docs.get(id);
		if (lacksWriter(this.#notes.get(id), doc?.clients ?? new Set())) return this.#note();
		clearTimeout(this.#noteTimer);
		this.#noteTimer = setTimeout(() => this.#note(), NOTE_AFTER);
	}
	#note() {
		clearTimeout(this.#noteTimer);
		const notes: Written[] = [];
		for (const id of this.#typedIn) {
			const doc = this.#docs.get(id);
			if (!doc || doc.standIn) continue;
			const note = noteOf(this.ws, doc, this.#notes.get(id));
			this.#notes.set(id, note);
			notes.push(note);
		}
		this.#typedIn.clear();
		void keepWritten(notes, !this.#notesRead);
	}

	/**
	 * Finds the words of this device's that were lost while the book was
	 * closed, says so once, and notes the sections as they are now.
	 */
	async findLost() {
		if (this.options.trashed) return;
		// Typed before a reload and not sent yet: nobody else has had it.
		for (const { ws, op } of await engine.unsent())
			if (ws === this.ws && op.entity === 'section_update')
				this.#unheardIn(String(op.fields.section_id)).add(op.id);
		const notes = await writtenIn(
			this.ws,
			this.#rows.map((r) => r.id)
		);
		this.#notesRead = true;
		const old: string[] = [];
		for (const note of notes) {
			if (this.#closed) return;
			const doc = this.#docs.get(note.section) ?? this.#open(note.section);
			if (!doc || doc.standIn) continue;
			for (const c of note.clients) doc.clients.add(c);
			if (!this.#notes.has(note.section)) this.#notes.set(note.section, note);
			const rows = docRows(this.#replica?.sectionUpdates(note.section) ?? []);
			const seen = new Set(note.rows);
			if (rows.some((r) => !seen.has(r.id))) {
				this.#lose(doc, lostSince(note, rows));
				this.#typedIn.add(note.section);
			} else if (isOld(note)) {
				old.push(note.section);
				this.#notes.delete(note.section);
			}
			await new Promise((r) => setTimeout(r));
		}
		this.#note();
		if (old.length) await forgetWritten(this.ws, old);
	}

	// Who else is here

	peers(): readonly Peer[] {
		return this.#presence?.peers() ?? [];
	}
	setCursor(cursor: PeerCursor | null) {
		this.#presence?.setCursor(cursor);
	}

	/** Saves what is left and lets the book go. */
	close() {
		if (this.#closed) return;
		this.save();
		this.#note();
		this.#closed = true;
		clearTimeout(this.#noteTimer);
		for (const end of this.#ends) end();
		this.#presence?.close();
		this.#listeners.clear();
		for (const doc of this.#docs.values()) doc.close();
		this.#docs.clear();
	}
}
