// One notebook's copy on this device. Every field carries the HLC that
// last set it; a field from elsewhere replaces the local one only if it is
// newer. The same rules are modeled in server/internal/syncer/syncer_test.go,
// whose convergence test is the proof they work.
import { uuid } from '../uuid';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { Clock, Made } from './hlc';
import type { Filter } from '../find/match';
import { linksIn } from '../links';
import { countTags, type TagCount } from '../tags';
import { bySortKey } from './sortkey';
import { startOf } from './hlc';
import {
	DEFAULTS,
	FIELD_KINDS,
	isWords,
	LISTS,
	type Attachment,
	type DictionaryWord,
	type Entity,
	type FieldKind,
	type FileVersion,
	type Folder,
	type NotebookTheme,
	type Note,
	type NoteComment,
	type NoteField,
	type NoteTemplate,
	type NoteThread,
	SORTS,
	type Favorite,
	type SavedSearch,
	type Subnotebook,
	type StoredFile,
	type TemplateField,
	type Values
} from './entities';

// A row first seen in a pull holds only the fields sent, and a value may come
// from a newer app: each converter falls back to the field's default.

const text = (v: unknown, or = ''): string => (typeof v === 'string' ? v : or);
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const texts = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const oneOf = <T extends string>(all: readonly T[], v: unknown, or: T): T =>
	all.includes(v as T) ? (v as T) : or;

function toSubnotebook(r: Row): Subnotebook {
	const v = r.values;
	return {
		id: r.id,
		name: text(v.name),
		description: text(v.description),
		color: text(v.color, 'blue'),
		icon: text(v.icon),
		sortBy: oneOf(SORTS, v.sort_by, 'hand'),
		language: text(v.language, 'en-US'),
		sortKey: text(v.sort_key),
		archivedAt: textOrNull(v.archived_at),
		ownerId: textOrNull(v.owner_id),
		private: v.private === true,
		deletedAt: textOrNull(v.deleted_at)
	};
}

function toPage(r: Row): Note {
	const v = r.values;
	return {
		id: r.id,
		subnotebookId: textOrNull(v.subnotebook_id),
		unfiledBy: textOrNull(v.unfiled_by),
		parentId: textOrNull(v.parent_id),
		createdBy: text(v.created_by),
		createdAt: hlcTime(r.clocks.created_by),
		templateId: textOrNull(v.template_id),
		day: textOrNull(v.day),
		title: text(v.title),
		body: text(v.body),
		aliases: texts(v.aliases),
		tags: texts(v.tags),
		icon: text(v.icon),
		pictureId: textOrNull(v.picture_id),
		sortKey: text(v.sort_key),
		pinnedAt: textOrNull(v.pinned_at),
		archivedAt: textOrNull(v.archived_at),
		deletedAt: textOrNull(v.deleted_at),
		lockedBy: textOrNull(v.locked_by),
		lockedAt: textOrNull(v.locked_at)
	};
}

/** A template's fields, without any that lacks what a field needs. */
function templateFields(v: unknown): TemplateField[] {
	if (!Array.isArray(v)) return [];
	const out: TemplateField[] = [];
	for (const f of v as Record<string, unknown>[]) {
		if (!f || typeof f.id !== 'string' || typeof f.name !== 'string') continue;
		const kind = oneOf<FieldKind>(FIELD_KINDS, f.kind, 'short_text');
		out.push({
			id: f.id,
			name: f.name,
			kind,
			...(kind === 'choice' ? { choices: texts(f.choices) } : {})
		});
	}
	return out;
}

function toTemplate(r: Row): NoteTemplate {
	const v = r.values;
	return {
		id: r.id,
		name: text(v.name),
		color: text(v.color, 'blue'),
		fields: templateFields(v.fields),
		body: text(v.body),
		tags: texts(v.tags),
		sortKey: text(v.sort_key),
		deletedAt: textOrNull(v.deleted_at)
	};
}

function toNoteField(r: Row): NoteField {
	const v = r.values;
	return {
		id: r.id,
		noteId: text(v.note_id),
		fieldId: textOrNull(v.field_id),
		name: text(v.name),
		kind: oneOf<FieldKind>(FIELD_KINDS, v.kind, 'short_text'),
		value: text(v.value),
		sortKey: text(v.sort_key)
	};
}

function toWord(r: Row): DictionaryWord {
	const v = r.values;
	return {
		id: r.id,
		userId: textOrNull(v.user_id),
		subnotebookId: textOrNull(v.subnotebook_id),
		word: text(v.word),
		ignored: v.ignored === true
	};
}

/** What a note says, of its own fields: not where it is, whether it is locked, nor what the server put down. */
const SAID = ['title', 'aliases', 'tags', 'template_id', 'icon', 'picture_id', 'created_by'];

const toFavorite = ({ id, values: v }: Row): Favorite => ({
	id,
	noteId: textOrNull(v.note_id),
	subnotebookId: textOrNull(v.subnotebook_id),
	sortKey: text(v.sort_key)
});

const toSearch = ({ id, values: v }: Row): SavedSearch => ({
	id,
	name: text(v.name),
	query: text(v.query),
	filters: Array.isArray(v.filters) ? (v.filters as Filter[]) : [],
	sortKey: text(v.sort_key)
});

/** Where notes are: in a subnotebook, or, null, in this person's Unfiled. */
const placeOf = (v: Values) => (typeof v.subnotebook_id === 'string' ? v.subnotebook_id : '');

const byId = (a: Row, b: Row) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
	a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) ||
	(a.id < b.id ? -1 : 1);

/** When an HLC was made, as an ISO time. */
function hlcTime(hlc: string | undefined): string {
	return new Date(Number(hlc?.slice(0, 13) ?? 0)).toISOString();
}

export interface Row {
	entity: Entity;
	id: string;
	values: Values;
	clocks: Record<string, string>;
}

/** What an edit changed in a row: its fields alone, or all of a row that it made. */
export interface Part extends Row {
	made?: true;
}

export interface Op {
	opId: string;
	entity: Entity;
	id: string;
	hlc: string;
	fields: Values;
	/** Kept on the device only: see deviceClock.ts. */
	made?: Made;
	/** What the lists and words among the fields were before: the server does to them what this did. */
	was?: Values;
	/** What of those words whoever wrote this had typed there last, from one letter to another. */
	own?: Record<string, [from: number, to: number]>;
	/** A row of a document that puts back what a text said before, and is no typing. */
	restore?: true;
	/** Puts a note in the trash only if the server finds nothing in it. */
	ifBlank?: true;
	/** With ifBlank: the note's history stays. */
	keepHistory?: true;
}

export interface OpResult {
	opId: string;
	status: 'applied' | 'duplicate' | 'rejected';
	message?: string;
	/**
	 * Tells some refusals apart: note_locked for a change to a locked note,
	 * doc_full and doc_refused for a row of a document. The app treats them
	 * alike: what was written goes to Recovered text. Only placed_elsewhere is
	 * apart: what the edit held is saved, in another row that the next pull
	 * brings, so this one goes and nobody is told.
	 */
	code?: string;
	row?: { entity: string; id: string; fields: Values; clocks: Record<string, string> };
	/** The clock the server gave the fields, where not the one that was sent. */
	hlc?: string;
}

/** What of an op says which fields it set: the values don't matter. */
export type Edit = Pick<Op, 'opId' | 'entity' | 'id' | 'hlc' | 'fields'>;

/**
 * A row without a rejected op: each field it was the last local write to goes
 * back to the server's copy, or away if the server has none. Null when nothing
 * is left of the row, and undefined when the op is not in it.
 */
export function takeBack(row: Row, op: Edit, server: OpResult['row']): Row | null | undefined {
	const values = { ...row.values };
	const clocks = { ...row.clocks };
	const mine = Object.keys(op.fields).filter((name) => clocks[name] === op.hlc);
	if (!mine.length) return undefined;
	for (const name of mine) {
		if (server) {
			values[name] = server.fields[name];
			clocks[name] = server.clocks[name];
		} else {
			delete values[name];
			delete clocks[name];
		}
	}
	return !server && !Object.keys(clocks).length ? null : { ...row, values, clocks };
}

/** What of an edit is still in a row: not the fields that were taken back since. */
export function stillIn(row: Row, part: Part): Part {
	const taken = Object.keys(part.clocks).filter((k) => (row.clocks[k] ?? '') < part.clocks[k]);
	if (!taken.length) return part;
	const left = (of: Record<string, unknown>) =>
		Object.fromEntries(Object.entries(of).filter(([name]) => !taken.includes(name)));
	return { ...part, values: left(part.values), clocks: left(part.clocks) as Row['clocks'] };
}

/** A row in which an edit has another clock, or undefined when the edit is not in it. */
export function redate(row: Row, op: Edit, hlc: string): Row | undefined {
	const mine = Object.keys(op.fields).filter((name) => row.clocks[name] === op.hlc);
	if (!mine.length) return undefined;
	return { ...row, clocks: { ...row.clocks, ...Object.fromEntries(mine.map((k) => [k, hlc])) } };
}

export const rowKey = (entity: string, id: string) => `${entity}/${id}`;

/** The entities whose rows hang off a note, by their note_id. */
export const NOTE_ROWS = (Object.keys(DEFAULTS) as Entity[]).filter(
	// A favorite names a note, and stays when that goes.
	(e) => 'note_id' in DEFAULTS[e] && e !== 'favorite'
);

/** Rows grouped under a key, for the indexes below. */
type Index = Map<string, Map<string, Row>>;

function index(map: Index, key: string, row: Row, add: boolean) {
	let rows = map.get(key);
	if (add) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: Replica's #version is what reacts
		if (!rows) map.set(key, (rows = new Map()));
		rows.set(row.id, row);
	} else if (rows) {
		rows.delete(row.id);
		if (!rows.size) map.delete(key);
	}
}

/** Whether a change to a row may be one to what tags there are, or how many notes have them. */
function changesTags(old: Row | undefined, now: Row | undefined): boolean {
	const row = now ?? old;
	if (row?.entity === 'subnotebook') return old?.values.deleted_at !== now?.values.deleted_at;
	if (row?.entity !== 'note' && row?.entity !== 'note_template') return false;
	const [was, is] = [old, now].map((r) => (r && r.values.deleted_at == null ? r.values : null));
	return (
		was?.tags !== is?.tags ||
		(was?.subnotebook_id !== is?.subnotebook_id && texts(is?.tags ?? was?.tags).length > 0)
	);
}

export class Replica {
	/** Every row; change it only through #set, #delete and replaceAll. */
	rows = new SvelteMap<string, Row>();
	/** The server's sync epoch these came with: another once it was restored from a backup. */
	epoch = '';
	/**
	 * The notes taken off this device since it opened, as they last were: moved
	 * where this person can't see them, or deleted for good. An edit still made to
	 * one goes to Recovered text (engine.svelte.ts).
	 */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: the rows are what is drawn
	readonly gone = new Map<string, Row>();

	// Indexes over the rows, so a query reads only the rows it is about
	// rather than the whole notebook: by entity, notes by their subnotebook (or
	// Unfiled), and the rows that hang off a note by entity and note.
	// They are plain maps kept in step with every change; #version, bumped by
	// every change, is what makes the queries reactive.
	#version = $state(0);
	/* eslint-disable svelte/prefer-svelte-reactivity -- plain on purpose, as above */
	#byEntity: Index = new Map();
	#byNote: Index = new Map();
	#byPlace: Index = new Map();
	// Notes by what their text links to (links.ts).
	#linksTo: Index = new Map();
	// Files: folders by the folder they are in and files by theirs (the
	// top of a subnotebook's or the notebook's files is top:<subnotebook or ''>),
	// and a file's versions and links by the file.
	#inFolder: Index = new Map();
	#byFile: Index = new Map();
	/** The tags there are, until a change that is about them. */
	#tags: Map<string, TagCount> | null = null;
	/* eslint-enable svelte/prefer-svelte-reactivity */

	#index(row: Row, add: boolean) {
		const v = row.values;
		index(this.#byEntity, row.entity, row, add);
		if (typeof v.note_id === 'string') index(this.#byNote, `${row.entity}/${v.note_id}`, row, add);
		if (row.entity === 'note') index(this.#byPlace, placeOf(v), row, add);
		if (row.entity === 'folder' || row.entity === 'file') {
			const up = (row.entity === 'folder' ? v.parent_id : v.folder_id) as string | null | undefined;
			const key = up ? up : `top:${(v.subnotebook_id as string | null | undefined) ?? ''}`;
			index(this.#inFolder, `${row.entity}/${key}`, row, add);
		}
		if (typeof v.file_id === 'string') index(this.#byFile, `${row.entity}/${v.file_id}`, row, add);
		const body = row.entity === 'note' ? v.body : null;
		if (typeof body === 'string' && body.includes(']('))
			for (const target of linksIn(body)) index(this.#linksTo, target, row, add);
	}

	#set(row: Row) {
		const key = rowKey(row.entity, row.id);
		const old = this.rows.get(key);
		if (old) this.#index(old, false);
		this.#index(row, true);
		if (changesTags(old, row)) this.#tags = null;
		this.rows.set(key, row);
		this.#bump();
	}

	#delete(entity: Entity, id: string) {
		const key = rowKey(entity, id);
		const old = this.rows.get(key);
		if (old) this.#index(old, false);
		if (changesTags(old, undefined)) this.#tags = null;
		this.rows.delete(key);
		this.#bump();
	}

	// Untracked, so an effect that edits the replica does not come to
	// depend on every change to it.
	#bump() {
		this.#version = untrack(() => this.#version) + 1;
	}

	/** The live rows of an index's bucket. */
	#liveIn(map: Index, key: string): Row[] {
		void this.#version;
		const out: Row[] = [];
		for (const r of map.get(key)?.values() ?? []) if (r.values.deleted_at == null) out.push(r);
		return out;
	}

	constructor(
		readonly notebookId: string,
		readonly clock: Clock
	) {}

	get(entity: Entity, id: string): Row | undefined {
		return this.rows.get(rowKey(entity, id));
	}

	/**
	 * Works out a local edit without applying it: the op that records it and
	 * the row as it will be. The engine saves both, then calls apply. `starts` says that it
	 * is only how a row starts that another device may have made too (hlc.ts).
	 */
	prepare(
		entity: Entity,
		id: string,
		given: Values,
		starts = false
	): { op: Op; row: Row; part: Part } {
		// A NUL, pasted or imported, is taken out: the server refuses text
		// holding one (Postgres can't store it), and nothing shows it.
		const fields: Values = Object.fromEntries(
			Object.entries(given).map(([k, v]) => [k, typeof v === 'string' ? v.replaceAll('\0', '') : v])
		);
		const old = this.get(entity, id);
		const before = Object.keys(fields).map((name) => old?.clocks[name] ?? '');
		const after = before.sort().at(-1) ?? '';
		const now = this.clock.tick(undefined, after);
		const hlc = starts ? startOf(now) : now;
		const made = starts ? undefined : this.clock.mark(after);
		const values = { ...(old?.values ?? DEFAULTS[entity]) };
		const clocks = { ...(old?.clocks ?? {}) };
		const was: Values = {};
		for (const name of old ? Object.keys(fields) : [])
			if (LISTS[entity]?.includes(name)) was[name] = old!.values[name] ?? [];
			else if (isWords(entity, name, old!.values)) was[name] = old!.values[name] ?? '';
		for (const [name, value] of Object.entries(fields)) {
			values[name] = value;
			clocks[name] = hlc;
		}
		return {
			op: {
				...{ opId: uuid(), entity, id, hlc, fields },
				...(Object.keys(was).length ? { was } : {}),
				...(made ? { made } : {})
			},
			row: { entity, id, values, clocks },
			part: {
				...{ entity, id },
				values: old ? fields : values,
				clocks: Object.fromEntries(Object.keys(fields).map((name) => [name, hlc])),
				...(old ? {} : { made: true })
			}
		};
	}

	apply(row: Row) {
		this.#set(row);
	}

	/** Applies a local edit at once and returns its op. */
	local(entity: Entity, id: string, fields: Values): Op {
		const { op, row } = this.prepare(entity, id, fields);
		this.apply(row);
		return op;
	}

	/**
	 * Merges fields from the server, keeping each local field that is newer.
	 * Returns the row if anything changed.
	 */
	remote(
		entity: Entity,
		id: string,
		fields: Values,
		clocks: Record<string, string>
	): Row | undefined {
		const old = this.get(entity, id);
		const values = { ...(old?.values ?? {}) };
		const merged = { ...(old?.clocks ?? {}) };
		let changed = false;
		for (const [name, value] of Object.entries(fields)) {
			const hlc = clocks[name];
			this.clock.observe(hlc);
			if (hlc > (merged[name] ?? '')) {
				values[name] = value;
				merged[name] = hlc;
				changed = true;
			}
		}
		if (!changed) return undefined;
		const row = { entity, id, values, clocks: merged };
		this.#set(row);
		if (entity === 'note') this.gone.delete(id);
		return row;
	}

	/** Undoes a rejected op, as takeBack does. Returns what that returns. */
	revert(op: Edit, server: OpResult['row']): Row | null | undefined {
		const row = this.get(op.entity, op.id);
		const next = row && takeBack(row, op, server);
		if (next === null) this.#delete(op.entity, op.id);
		else if (next) this.#set(next);
		return next;
	}

	/**
	 * Takes a row out altogether: a row of a document the server merged
	 * into another, which is no use kept.
	 */
	forget(entity: Entity, id: string) {
		this.#delete(entity, id);
	}

	/**
	 * Takes a note and everything on it out, and says which rows went. The notes
	 * under it stay: the server says of each by itself.
	 */
	takeAway(noteId: string): Row[] {
		const note = this.get('note', noteId);
		const rows = [...(note ? [note] : []), ...this.rowsOnNote(noteId)];
		for (const r of rows) this.#delete(r.entity, r.id);
		if (note) this.gone.set(noteId, note);
		return rows;
	}

	/** Replaces everything, as after a bootstrap. */
	replaceAll(rows: Row[]) {
		this.rows.clear();
		this.#tags = null;
		for (const map of [
			this.#byEntity,
			this.#byNote,
			this.#byPlace,
			this.#linksTo,
			this.#inFolder,
			this.#byFile
		])
			map.clear();
		for (const r of rows) {
			for (const hlc of Object.values(r.clocks)) this.clock.observe(hlc);
			this.#index(r, true);
			this.rows.set(rowKey(r.entity, r.id), r);
		}
		this.#bump();
	}

	// Typed views of live rows.

	#live(entity: Entity): Row[] {
		return this.#liveIn(this.#byEntity, entity);
	}

	#subnotebooks(archived: boolean): Subnotebook[] {
		return this.#live('subnotebook')
			.filter((r) => (r.values.archived_at != null) === archived)
			.map(toSubnotebook)
			.sort(bySortKey);
	}

	/** The subnotebooks in use, in order; archived ones are left out. */
	subnotebooks(): Subnotebook[] {
		return this.#subnotebooks(false);
	}

	archivedSubnotebooks(): Subnotebook[] {
		return this.#subnotebooks(true);
	}

	/** A subnotebook that is not in the trash, archived or not. */
	subnotebook(id: string): Subnotebook | undefined {
		const r = this.get('subnotebook', id);
		return r && r.values.deleted_at == null ? toSubnotebook(r) : undefined;
	}

	/** A subnotebook, in the trash or not: its own note still says where it went. */
	anySubnotebook(id: string): Subnotebook | undefined {
		const r = this.get('subnotebook', id);
		return r && toSubnotebook(r);
	}

	/** The rows of a note's live document, oldest first. */
	noteUpdates(noteId: string): Row[] {
		return this.#liveIn(this.#byNote, `note_update/${noteId}`).sort(byId);
	}

	/**
	 * The notes of a subnotebook, or, null, of this person's Unfiled, by hand: without
	 * those put away, which withArchived has too.
	 */
	notes(subnotebookId: string | null): Note[] {
		return this.withArchived(subnotebookId).filter((n) => !n.archivedAt);
	}

	/** All the live notes of a place, those put away among them. */
	withArchived(subnotebookId: string | null): Note[] {
		return this.#liveIn(this.#byPlace, subnotebookId ?? '')
			.map(toPage)
			.sort(bySortKey);
	}

	/** The notes put away, but for those of a subnotebook in the trash. */
	archivedNotes(): Note[] {
		return this.liveNotes()
			.filter((r) => r.values.archived_at != null)
			.map(toPage);
	}

	/** Every note of a place, deleted ones too: for bringing one back and for moving. */
	everyNote(subnotebookId: string | null): Note[] {
		void this.#version;
		return [...(this.#byPlace.get(subnotebookId ?? '')?.values() ?? [])]
			.map(toPage)
			.sort(bySortKey);
	}

	/** This person's live unfiled notes, the newest first. */
	unfiled(): Note[] {
		return this.notes(null).sort(
			(a, b) =>
				(a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) || bySortKey(b, a)
		);
	}

	/** The same as notes. */
	liveNoteList(): Note[] {
		return this.liveNotes().map(toPage);
	}

	/** The live daily notes, but for those of a subnotebook in the trash. */
	dayNotes(): Note[] {
		return this.liveNotes()
			.filter((r) => typeof r.values.day === 'string')
			.map(toPage);
	}

	/** How many notes a place shows. */
	noteCount(subnotebookId: string | null): number {
		return this.#liveIn(this.#byPlace, subnotebookId ?? '').filter(
			(r) => r.values.archived_at == null
		).length;
	}

	/** Every row that hangs off a note, deleted ones too. */
	rowsOnNote(noteId: string): Row[] {
		return NOTE_ROWS.flatMap((e) => [...(this.#byNote.get(`${e}/${noteId}`)?.values() ?? [])]);
	}

	/** When a note was last changed, as an ISO time: its own fields, or what was typed in it. */
	noteEdited(noteId: string): string {
		return hlcTime(this.noteClock(noteId));
	}

	/** When what a note says was last changed: its words, tags and fields, wherever it was put since. */
	noteSaid(noteId: string): string {
		const r = this.get('note', noteId);
		let newest = '';
		for (const k of SAID) if ((r?.clocks[k] ?? '') > newest) newest = r!.clocks[k];
		return hlcTime(this.#newestOn(noteId, newest));
	}

	/** The clock of a note's last change. */
	noteClock(noteId: string): string {
		let newest = '';
		const take = (r: Row | undefined) => {
			for (const c of Object.values(r?.clocks ?? {})) if (c > newest) newest = c;
		};
		take(this.get('note', noteId));
		return this.#newestOn(noteId, newest);
	}

	/** The newest clock of a note's text and fields, or this one. */
	#newestOn(noteId: string, newest: string): string {
		for (const entity of ['note_update', 'note_field'])
			for (const r of this.#liveIn(this.#byNote, `${entity}/${noteId}`))
				for (const c of Object.values(r.clocks)) if (c > newest) newest = c;
		return newest;
	}

	/** The last thing typed in a note's text, as its row. */
	lastTyped(noteId: string): Row | undefined {
		let last: Row | undefined;
		for (const r of this.#liveIn(this.#byNote, `note_update/${noteId}`))
			if (!last || (r.clocks.data ?? '') > (last.clocks.data ?? '')) last = r;
		return last;
	}

	/** The notebook's note templates, in order. Always empty for a guest. */
	templates(): NoteTemplate[] {
		return this.#live('note_template').map(toTemplate).sort(bySortKey);
	}

	/** A template that is not in the trash. */
	template(id: string | null): NoteTemplate | undefined {
		const r = id ? this.get('note_template', id) : undefined;
		return r && r.values.deleted_at == null ? toTemplate(r) : undefined;
	}

	/** The rows of a note's fields. */
	fieldRows(noteId: string): Row[] {
		return this.#liveIn(this.#byNote, `note_field/${noteId}`);
	}

	/** A note's fields, in order. */
	noteFields(noteId: string): NoteField[] {
		return this.fieldRows(noteId).map(toNoteField).sort(bySortKey);
	}

	/** A note, deleted or not. */
	note(id: string): Note | undefined {
		const r = this.get('note', id);
		return r ? toPage(r) : undefined;
	}

	/** The live notes whose text links to a note. */
	linkedFrom(id: string): Note[] {
		return this.#liveIn(this.#linksTo, id)
			.filter((r) => r.id !== id)
			.map(toPage);
	}

	/** The rows of the live notes, but for those of a subnotebook in the trash. */
	liveNotes(): Row[] {
		return this.#live('note').filter((r) => !this.#inTrash(r.values.subnotebook_id));
	}

	/** Goes up with every change: reading it is following them all. */
	get changes(): number {
		return this.#version;
	}

	/** Whether a note is one of those. */
	isLive(noteId: string): boolean {
		void this.#version;
		const r = this.get('note', noteId);
		return !!r && r.values.deleted_at == null && !this.#inTrash(r.values.subnotebook_id);
	}

	/** Those of them that have tags, the oldest first. */
	taggedNotes(): Note[] {
		const made = (r: Row) => r.clocks.created_by ?? '';
		return this.liveNotes()
			.filter((r) => texts(r.values.tags).length > 0)
			.sort((a, b) => (made(a) < made(b) ? -1 : made(a) > made(b) ? 1 : byId(a, b)))
			.map(toPage);
	}

	#inTrash(subnotebookId: unknown): boolean {
		return (
			typeof subnotebookId === 'string' &&
			this.get('subnotebook', subnotebookId)?.values.deleted_at != null
		);
	}

	/** The tags on those notes and templates, by their keys (tags.ts). Worked out again only once one changed. */
	tags(): ReadonlyMap<string, TagCount> {
		void this.#version;
		return (this.#tags ??= countTags(this.taggedNotes(), this.templates()));
	}

	/** Every live note the device holds, wherever it is: for search. */
	allNotes(): Note[] {
		return this.#live('note').map(toPage);
	}

	/** A note's files. */
	noteAttachments(noteId: string): Attachment[] {
		return this.#liveIn(this.#byNote, `note_attachment/${noteId}`).map((r): Attachment => ({
			id: r.id,
			noteId,
			filename: r.values.filename as string,
			mime: r.values.mime as string,
			size: Number(r.values.size),
			uploadedBy: r.values.uploaded_by as string
		}));
	}

	// Files (lib/files.ts). A folder or file is in its folder, or at the top
	// of its subnotebook's files or Notebook Files (subnotebookId null).

	#folder(r: Row): Folder {
		const v = r.values;
		return {
			id: r.id,
			subnotebookId: (v.subnotebook_id as string | null | undefined) ?? null,
			parentId: (v.parent_id as string | null | undefined) ?? null,
			name: (v.name as string | undefined) ?? '',
			madeBy: (v.made_by as string | undefined) ?? '',
			deletedAt: (v.deleted_at as string | null | undefined) ?? null
		};
	}

	#toVersion(r: Row): FileVersion {
		const v = r.values;
		return {
			id: r.id,
			fileId: v.file_id as string,
			number: Number(v.number ?? 1),
			mime: (v.mime as string | undefined) ?? '',
			size: Number(v.size ?? 0),
			uploadedBy: (v.uploaded_by as string | undefined) ?? '',
			at: hlcTime(r.clocks.storage_key ?? r.clocks.file_id)
		};
	}

	#file(r: Row): StoredFile {
		const v = r.values;
		return {
			id: r.id,
			subnotebookId: (v.subnotebook_id as string | null | undefined) ?? null,
			folderId: (v.folder_id as string | null | undefined) ?? null,
			name: (v.name as string | undefined) ?? '',
			uploadedBy: (v.uploaded_by as string | undefined) ?? '',
			deletedAt: (v.deleted_at as string | null | undefined) ?? null,
			current: this.fileVersions(r.id)[0] ?? null,
			checkedOutBy: (v.checked_out_by as string | null | undefined) ?? null,
			checkedOutAt: (v.checked_out_at as string | null | undefined) ?? null
		};
	}

	/** A folder, deleted or not. */
	folder(id: string): Folder | undefined {
		const r = this.get('folder', id);
		return r && this.#folder(r);
	}

	/** The live folders in a folder, or at the top of a subnotebook's files (or, null, Notebook Files). */
	folders(subnotebookId: string | null, folderId: string | null): Folder[] {
		const key = folderId ?? `top:${subnotebookId ?? ''}`;
		return this.#liveIn(this.#inFolder, `folder/${key}`)
			.map((r) => this.#folder(r))
			.sort(byName);
	}

	/** The live files in a folder, or at the top, as folders(). */
	files(subnotebookId: string | null, folderId: string | null): StoredFile[] {
		const key = folderId ?? `top:${subnotebookId ?? ''}`;
		return this.#liveIn(this.#inFolder, `file/${key}`)
			.map((r) => this.#file(r))
			.sort(byName);
	}

	/** A file, deleted or not. */
	file(id: string): StoredFile | undefined {
		const r = this.get('file', id);
		return r && this.#file(r);
	}

	/** Every live folder and file of the notebook, for search and moving. */
	allFolders(): Folder[] {
		return this.#live('folder').map((r) => this.#folder(r));
	}

	allFiles(): StoredFile[] {
		return this.#live('file').map((r) => this.#file(r));
	}

	/** A file's live versions, newest first: the first is the one it shows. */
	fileVersions(fileId: string): FileVersion[] {
		return this.#liveIn(this.#byFile, `file_version/${fileId}`)
			.map((r) => this.#toVersion(r))
			.sort((a, b) => b.number - a.number || (a.at < b.at ? 1 : -1));
	}

	/** The notes that link to a file and are not deleted. */
	fileLinks(fileId: string): { id: string; linkId: string }[] {
		const out: { id: string; linkId: string }[] = [];
		for (const r of this.#liveIn(this.#byFile, `note_file/${fileId}`)) {
			const id = r.values.note_id as string;
			const note = this.note(id);
			if (note && !note.deletedAt) out.push({ id, linkId: r.id });
		}
		return out;
	}

	/** The files a note links to, by name; a file deleted is left out. */
	linkedFiles(noteId: string): StoredFile[] {
		const out: StoredFile[] = [];
		for (const r of this.#liveIn(this.#byNote, `note_file/${noteId}`)) {
			const f = this.file(r.values.file_id as string);
			if (f && !f.deletedAt) out.push(f);
		}
		return out.sort(byName);
	}

	/** How many live drawings a note has. */
	drawingCount(noteId: string): number {
		return this.#liveIn(this.#byNote, `note_drawing/${noteId}`).length;
	}

	/** A drawing's live shapes as rows (drawing.ts reads them, loaded only with a drawing). */
	drawingRows(noteId: string, drawingId: string): Row[] {
		return this.#liveIn(this.#byNote, `drawing_shape/${noteId}`).filter(
			(r) => r.values.drawing_id === drawingId
		);
	}

	/** A note's comment threads, oldest first. */
	noteThreads(noteId: string): NoteThread[] {
		return this.#liveIn(this.#byNote, `note_thread/${noteId}`)
			.map((r): NoteThread => ({
				id: r.id,
				noteId,
				createdBy: r.values.created_by as string,
				quote: r.values.quote as string,
				anchor: (r.values.anchor as string | undefined) ?? '',
				resolvedAt: (r.values.resolved_at as string | null) ?? null,
				createdAt: hlcTime(r.clocks.created_by)
			}))
			.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
	}

	/** The comments on a note's threads, oldest first. */
	noteComments(noteId: string): NoteComment[] {
		return this.#liveIn(this.#byNote, `note_comment/${noteId}`)
			.map((r): NoteComment => ({
				id: r.id,
				threadId: r.values.thread_id as string,
				authorId: r.values.author_id as string,
				body: r.values.body as string,
				editedAt: (r.values.edited_at as string | null) ?? null,
				createdAt: hlcTime(r.clocks.author_id)
			}))
			.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
	}

	/** The words the spell checker accepts, in every list this person has. */
	words(): DictionaryWord[] {
		return this.#live('dictionary_word').map(toWord);
	}

	/** What this person keeps at hand, in their order: some of it may be gone. */
	favorites(): Favorite[] {
		return this.#live('favorite').map(toFavorite).sort(bySortKey);
	}

	/** This person's saved searches, in their order. */
	searches(): SavedSearch[] {
		return this.#live('saved_search').map(toSearch).sort(bySortKey);
	}

	/** The themes the notebook offers, in their order. */
	notebookThemes(): NotebookTheme[] {
		return this.#live('notebook_theme').map(toNotebookTheme).sort(bySortKey);
	}

	/** One theme the notebook offers, unless it was unpublished. */
	notebookTheme(id: string): NotebookTheme | undefined {
		const r = this.get('notebook_theme', id);
		return r && !r.values.deleted_at ? toNotebookTheme(r) : undefined;
	}
}

function toNotebookTheme(r: Row): NotebookTheme {
	const v = r.values;
	return {
		id: r.id,
		name: (v.name as string | undefined) ?? '',
		body: v.body,
		sourceId: (v.source_id as string | null | undefined) ?? null,
		suggestedAt: (v.suggested_at as string | null | undefined) ?? null,
		publishedBy: (v.published_by as string | null | undefined) ?? null,
		publishedAt: (v.published_at as string | null | undefined) ?? null,
		sortKey: (v.sort_key as string | undefined) ?? ''
	};
}
