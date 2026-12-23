// A book kept in memory, shared by people who may each be offline: what the
// tests and the harness edit, and an example of what a BookSource does. A
// section's fields go by the last write, its text by Yjs, as on the server.
import * as Y from 'yjs';
import { keyBetween } from '../sync/sortkey';
import { uuid } from '../uuid';
import { receive, wordsAdded, type Dropped } from './lost';
import type {
	BookSource,
	LostText,
	NewSection,
	Peer,
	PeerCursor,
	SectionPlace,
	SectionRow,
	SourceEvent
} from './source';

/** trashed names the time it went to the trash, the same for all that went together; '' when it is live. */
type Fields = Omit<SectionRow, 'id'> & { trashed: string };
type Stamp = [clock: number, by: string];

type Op =
	| { kind: 'row'; id: string; fields: Partial<Fields>; stamp: Stamp }
	| { kind: 'text'; id: string; update: Uint8Array };

interface Message {
	from: string;
	author: string;
	ops: Op[];
	/** How much of the log its sender had by then. */
	seen: number;
}

export interface Person {
	id: string;
	name: string;
	color: string;
}

const later = (a: Stamp, b: Stamp) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
const bySortKey = (a: SectionRow, b: SectionRow) =>
	a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1;

/** Where everyone's changes meet. */
export class Hub {
	log: Message[] = [];
	people = new Set<MemorySource>();

	/** draw gives the numbers IDs are made of, for a test that has to come out the same each time. */
	constructor(
		readonly language = 'en-US',
		readonly draw: (() => number) | null = null
	) {}

	newId(): string {
		const { draw } = this;
		return draw
			? Array.from({ length: 4 }, () => Math.floor(draw() * 2 ** 32).toString(36)).join('-')
			: uuid();
	}

	/** Someone opens the book. They start with everything sent so far. */
	join(person: Person): MemorySource {
		const s = new MemorySource(this, person);
		this.people.add(s);
		return s;
	}

	/** Hands everyone who is online whatever they have not had. */
	pass() {
		for (const p of this.people) p.take();
	}
}

const FROM_HUB = Symbol('hub');

export class MemorySource implements BookSource {
	#rows = new Map<string, { row: Fields; stamps: Partial<Record<keyof Fields, Stamp>> }>();
	#docs = new Map<string, Y.Doc>();
	#authors = new Map<number, string>();
	#listeners = new Set<(e: SourceEvent) => void>();
	#outbox: Message[] = [];
	#group: Op[] | null = null;
	#seen = 0;
	#clock = 0;
	#online = true;
	#readOnly = false;
	#sorted: SectionRow[] | null = null;
	cursor: PeerCursor | null = null;
	readonly lost: LostText[] = [];
	readonly deviceId: string;

	constructor(
		readonly hub: Hub,
		readonly person: Person
	) {
		this.deviceId = hub.newId();
		this.take();
	}

	get language() {
		return this.hub.language;
	}
	get readOnly() {
		return this.#readOnly;
	}
	set readOnly(v: boolean) {
		this.#readOnly = v;
		this.#tell({ type: 'readonly' });
	}
	get online() {
		return this.#online;
	}
	set online(v: boolean) {
		this.#online = v;
		if (v) {
			this.#send();
			this.take();
		}
		for (const p of this.hub.people) p.#tell({ type: 'peers' });
	}

	#tell(e: SourceEvent) {
		for (const l of [...this.#listeners]) l(e);
	}
	subscribe(listener: (e: SourceEvent) => void) {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	}

	// What the hub sends

	/** Applies what others have sent since the last time. */
	take() {
		if (!this.#online) return;
		let rows = false;
		// What one person typed letter by letter is one passage, if it is lost.
		const texts: { id: string; author: string; updates: Uint8Array[] }[] = [];
		const trashed = new Map<string, number>();
		while (this.#seen < this.hub.log.length) {
			const m = this.hub.log[this.#seen++];
			if (m.from === this.deviceId) continue;
			for (const op of m.ops)
				if (op.kind === 'row') {
					const was = this.#isTrashed(op.id);
					this.#set(op.id, op.fields, op.stamp);
					if (!was && this.#isTrashed(op.id)) trashed.set(op.id, m.seen);
					rows = true;
				}
			for (const op of m.ops)
				if (op.kind === 'text') {
					const last = texts.at(-1);
					if (last?.id === op.id && last.author === m.author) last.updates.push(op.update);
					else texts.push({ id: op.id, author: m.author, updates: [op.update] });
				}
		}
		// Rows first: a scene that was split has its new one by the time words leave it.
		for (const t of texts) this.#text(t.id, Y.mergeUpdates(t.updates), t.author);
		if (rows) this.#tell({ type: 'sections' });
		for (const [id, seen] of trashed) if (this.#isTrashed(id)) this.#unheard(id, seen);
	}

	/** The words typed here in a section that someone put in the trash before they had them. */
	#unheard(id: string, seen: number) {
		const without = new Y.Doc();
		const ours: Uint8Array[] = [];
		this.hub.log.forEach((m, i) => {
			for (const op of m.ops)
				if (op.kind === 'text' && op.id === id) {
					if (m.from === this.deviceId && i >= seen) ours.push(op.update);
					else Y.applyUpdate(without, op.update);
				}
		});
		if (ours.length) this.#lose(id, wordsAdded(without, Y.mergeUpdates(ours)), 'section-removed');
		without.destroy();
	}
	#lose(id: string, dropped: Dropped[], why: LostText['why']) {
		for (const d of dropped) {
			const mine = why === 'section-removed' || d.client === this.#docs.get(id)?.clientID;
			const lost: LostText = {
				key: d.key,
				text: d.text,
				sectionId: id,
				author: mine ? this.person.id : (this.#authors.get(d.client) ?? null),
				why
			};
			this.lost.push(lost);
			this.#tell({ type: 'lost', lost });
		}
	}

	#text(id: string, update: Uint8Array, author: string) {
		const doc = this.#ensure(id);
		for (const s of Y.decodeUpdate(update).structs) this.#authors.set(s.id.client, author);
		this.#lose(id, receive(doc, update, FROM_HUB), 'text-removed');
	}

	#send() {
		if (!this.#online || !this.#outbox.length) return;
		this.hub.log.push(...this.#outbox);
		this.#outbox = [];
		this.hub.pass();
	}

	#add(op: Op) {
		if (this.#group) {
			this.#group.push(op);
			return;
		}
		this.#outbox.push({ from: this.deviceId, author: this.person.id, ops: [op], seen: this.#seen });
		this.#send();
	}

	together(change: () => void) {
		if (this.#group) return change();
		this.#group = [];
		try {
			change();
		} finally {
			const ops = this.#group;
			this.#group = null;
			if (ops.length) {
				this.#outbox.push({ from: this.deviceId, author: this.person.id, ops, seen: this.#seen });
				this.#send();
			}
		}
	}

	// Sections

	#set(id: string, fields: Partial<Fields>, stamp: Stamp) {
		this.#clock = Math.max(this.#clock, stamp[0]);
		let had = this.#rows.get(id);
		if (!had) {
			had = {
				row: {
					parentId: null,
					kind: 'scene',
					role: '',
					title: '',
					numbered: true,
					included: true,
					sortKey: 'a0',
					trashed: ''
				},
				stamps: {}
			};
			this.#rows.set(id, had);
		}
		for (const key of Object.keys(fields) as (keyof Fields)[]) {
			const was = had.stamps[key];
			if (was && !later(stamp, was)) continue;
			(had.row as unknown as Record<string, unknown>)[key] = fields[key];
			had.stamps[key] = stamp;
		}
		this.#sorted = null;
	}
	#write(id: string, fields: Partial<Fields>) {
		const stamp: Stamp = [++this.#clock, this.deviceId];
		this.#set(id, fields, stamp);
		this.#add({ kind: 'row', id, fields, stamp });
		this.#tell({ type: 'sections' });
	}

	/** By its own row alone: a scene someone made in a chapter that was in the trash by then is live. */
	#isTrashed(id: string): boolean {
		return !!this.#rows.get(id)?.row.trashed;
	}
	/** A section and all under it that went to the trash at the same time, or that are live. */
	#gathered(id: string): string[] {
		const out = [id];
		const when = this.#rows.get(id)?.row.trashed;
		// It grows as it is gone through.
		for (const at of out)
			for (const [child, { row }] of this.#rows)
				if (row.parentId === at && row.trashed === when && !out.includes(child)) out.push(child);
		return out;
	}

	sections(): readonly SectionRow[] {
		this.#sorted ??= [...this.#rows]
			.filter(([id]) => !this.#isTrashed(id))
			.map(([id, { row }]) => {
				const { parentId, kind, role, title, numbered, included, sortKey } = row;
				return { id, parentId, kind, role, title, numbered, included, sortKey };
			})
			.sort(bySortKey);
		return this.#sorted;
	}

	#key(place: SectionPlace): string {
		const { before, after } = place;
		if (place.key) return place.key;
		// Two people can give two sections one key; between those is after them.
		if (before !== null && after !== null && before >= after) return keyBetween(before, null);
		return keyBetween(before, after);
	}

	create(section: NewSection, place: SectionPlace): string {
		const id = this.hub.newId();
		this.#ensure(id);
		this.#write(id, {
			parentId: place.parentId,
			kind: section.kind,
			role: section.role ?? '',
			title: section.title ?? '',
			numbered: section.numbered ?? true,
			included: section.included ?? true,
			sortKey: this.#key(place),
			trashed: ''
		});
		return id;
	}
	update(id: string, fields: { title?: string; numbered?: boolean; included?: boolean }) {
		this.#write(id, fields);
	}
	move(id: string, place: SectionPlace) {
		this.#write(id, { parentId: place.parentId, sortKey: this.#key(place) });
	}
	trash(id: string) {
		const when = `${this.#clock + 1} ${this.deviceId}`;
		this.together(() => {
			for (const at of this.#gathered(id)) this.#write(at, { trashed: when });
		});
	}
	restore(id: string) {
		const all = this.#gathered(id);
		// What it is in comes back too, so that it has somewhere to be.
		for (let up = this.#rows.get(id)?.row.parentId; up && !all.includes(up);) {
			const { row } = this.#rows.get(up)!;
			if (row.trashed) all.push(up);
			up = row.parentId;
		}
		this.together(() => {
			for (const at of all) this.#write(at, { trashed: '' });
		});
	}

	// Text

	#ensure(id: string): Y.Doc {
		let doc = this.#docs.get(id);
		if (!doc) {
			doc = new Y.Doc();
			if (this.hub.draw) doc.clientID = Math.floor(this.hub.draw() * 2 ** 32);
			this.#docs.set(id, doc);
			doc.on('update', (update: Uint8Array, origin: unknown) => {
				if (origin !== FROM_HUB) this.#add({ kind: 'text', id, update });
			});
		}
		return doc;
	}
	async load(ids: string[]) {
		for (const id of ids) this.#ensure(id);
	}
	doc(id: string) {
		return this.#docs.get(id);
	}
	/** Every change is passed on as it is made. */
	save: BookSource['save'] = () => {};

	/** Swaps a document for a fresh one saying the same, as after typing the server refused. */
	replace(id: string, state = Y.encodeStateAsUpdate(this.#ensure(id))) {
		this.#docs.delete(id);
		Y.applyUpdate(this.#ensure(id), state, FROM_HUB);
		this.#tell({ type: 'replaced', sectionId: id });
	}

	// Who else is here

	peers(): Peer[] {
		if (!this.#online) return [];
		const out: Peer[] = [];
		for (const p of this.hub.people)
			if (p !== this && p.#online)
				out.push({
					id: p.deviceId,
					userId: p.person.id,
					name: p.person.name,
					color: p.person.color,
					cursor: p.cursor
				});
		return out;
	}
	setCursor(cursor: PeerCursor | null) {
		if (JSON.stringify(cursor) === JSON.stringify(this.cursor)) return;
		this.cursor = cursor;
		for (const p of this.hub.people) if (p !== this) p.#tell({ type: 'peers' });
	}
	leave() {
		this.hub.people.delete(this);
		for (const p of this.hub.people) p.#tell({ type: 'peers' });
	}
}
