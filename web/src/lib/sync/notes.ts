// What the app can do with notes: made, from a template or blank, moved,
// locked, deleted and brought back; their fields, other names and pictures;
// and the templates. Apart from data.ts, so what never shows a note never
// loads it. A note is in a subnotebook or in its owner's Unfiled, and what is
// under it is always in the same place.
import { rightNow } from './deviceClock';
import { lockedUnder } from '../noteLock';
import { PALETTE } from '../theme/palette';
import { session } from '../session.svelte';
import { hasTag, joinTags, MAX_TAGS } from '../tags';
import { comeBack, outermost, under } from '../tree';
import { uuid } from '../uuid';
import { keyAfter, keyIn, replicaOf, setDeleted, setSubnotebookDeleted } from './data';
import { engine, type EditOptions } from './engine.svelte';
import type { FieldKind, Note, NoteTemplate, TemplateField, Values } from './entities';
import { makeNote } from './unmade';
import { noteFieldId } from './workedids';

/** Whoever is signed in. */
const me = () => engine.user ?? session.user?.id ?? '';

/** The columns that say a note is in a subnotebook, or, null, in this person's Unfiled. */
const placed = (subnotebookId: string | null): Values =>
	subnotebookId === null
		? { subnotebook_id: null, unfiled_by: me() }
		: { subnotebook_id: subnotebookId, unfiled_by: null };

export interface NewNote {
	/** The subnotebook it is in, or null for Unfiled. The note it is under decides, if there is one. */
	subnotebookId: string | null;
	title?: string;
	/** The note it is under, or null for the top. */
	parentId?: string | null;
	/** What it starts from: its fields are made, all empty, and it has its tags. */
	template?: NoteTemplate | null;
	/** Tags of its own, after the template's. */
	tags?: string[];
	/** Text of its own, for one that starts with some. */
	body?: string;
	/** Its ID, for one that was known by it before it was made. */
	id?: string;
}

/**
 * Makes a note, last among its siblings, as one step to undo unless undoable is
 * false. A template's text is not put in: whoever shows the note types it into the
 * live document, so that it can be edited offline (DocEditor's fill).
 */
export async function createNote(
	ws: string,
	note: NewNote,
	opts: { undoable?: boolean } = {}
): Promise<string> {
	const id = note.id ?? uuid();
	if (note.parentId) makeNote(note.parentId);
	const template = note.template ?? null;
	const above = note.parentId ? replicaOf(ws).note(note.parentId) : undefined;
	const parentId = above?.id ?? null;
	const subnotebookId = above ? above.subnotebookId : note.subnotebookId;
	const tags = joinTags(template?.tags ?? [], note.tags ?? []);
	await engine.together(
		ws,
		() => {
			void engine.mutate(ws, 'note', id, (replica) => ({
				...placed(subnotebookId),
				parent_id: parentId,
				created_by: me(),
				...(template ? { template_id: template.id } : {}),
				...(above?.archivedAt ? { archived_at: above.archivedAt } : {}),
				title: note.title?.trim() ?? '',
				body: note.body ?? '',
				...(tags.length ? { tags } : {}),
				sort_key: keyAfter(
					replica.withArchived(subnotebookId).filter((p) => p.parentId === parentId)
				),
				deleted_at: null
			}));
			if (template) addFields(ws, id, template.fields);
		},
		opts
	);
	return id;
}

/** Gives a note the fields it lacks of those given, after the ones it has. */
export function addFields(
	ws: string,
	noteId: string,
	fields: TemplateField[],
	opts: EditOptions = {}
) {
	for (const f of fields) {
		const id = noteFieldId(noteId, f.id);
		const old = replicaOf(ws).get('note_field', id);
		if (old && old.values.deleted_at == null) continue;
		const looks = { name: f.name, sort_key: keyAfter(replicaOf(ws).noteFields(noteId)) };
		// Another device may have made it too, and it may be filled in there.
		if (!old)
			void engine.mutate(
				ws,
				'note_field',
				id,
				{ note_id: noteId, field_id: f.id, kind: f.kind, value: '', ...looks },
				{ ...opts, starts: true }
			);
		// By itself, so that it is there also when it was taken off the note there.
		void engine.mutate(ws, 'note_field', id, { ...(old ? looks : {}), deleted_at: null }, opts);
	}
}

export function setNoteTitle(ws: string, noteId: string, title: string, opts?: EditOptions) {
	return engine.mutate(ws, 'note', noteId, { title: title.trim() }, opts);
}

/**
 * Locks a note against changes in the name of whoever is signed in, or
 * unlocks it (noteLock.ts). The two fields go together.
 */
export function setNoteLock(ws: string, noteId: string, locked: boolean) {
	const who = locked ? me() || null : null;
	return engine.mutate(ws, 'note', noteId, {
		locked_by: who,
		locked_at: who ? rightNow() : null
	});
}

/** Where a note goes: a place, a note of it or the top, and the siblings' keys around it. */
export interface NotePlace {
	/** A subnotebook, null for Unfiled, or left out for the place it is in. */
	subnotebookId?: string | null;
	parentId: string | null;
	before: string | null;
	after: string | null;
}

/**
 * Puts a note, with everything under it, at a place. The server refuses one
 * inside itself. What is under it, in the trash too, is told the place as
 * well, so that it shows there before the server has heard.
 */
export function moveNote(ws: string, noteId: string, to: NotePlace): Promise<void> {
	const replica = replicaOf(ws);
	const note = replica.note(noteId);
	if (!note) return Promise.resolve();
	const target = to.subnotebookId === undefined ? note.subnotebookId : to.subnotebookId;
	return engine.together(ws, () =>
		put(ws, note, target, { parent_id: to.parentId, sort_key: keyIn(to.before, to.after) })
	);
}

/** Moves one note to a place, inside together(). */
function put(ws: string, note: Note, subnotebookId: string | null, own: Values) {
	const same = note.subnotebookId === subnotebookId;
	const inside = same ? [] : under(replicaOf(ws).everyNote(note.subnotebookId), note.id);
	void engine.mutate(ws, 'note', note.id, { ...(same ? {} : placed(subnotebookId)), ...own });
	for (const p of inside) void engine.mutate(ws, 'note', p.id, placed(subnotebookId));
}

/** What a move or a deletion of several notes takes, and what it leaves. */
export interface MovedNotes {
	/** The notes that go, without those under them, which go along. */
	moved: Note[];
	/** Those that stay, being locked or having a locked note under them. */
	stayed: Note[];
}

/**
 * Of the notes picked, which can be moved or deleted. One inside another of them goes
 * along with that one, and is not counted twice.
 */
export function whatGoes(ws: string, noteIds: Iterable<string>): MovedNotes {
	const live = replicaOf(ws).allNotes();
	const out: MovedNotes = { moved: [], stayed: [] };
	for (const note of outermost(live, noteIds))
		out[note.lockedBy || lockedUnder(live, note.id) ? 'stayed' : 'moved'].push(note);
	return out;
}

/**
 * Moves notes, with everything under each, to a subnotebook or to Unfiled, at the
 * end of its list or of a note's in it: one step to undo, however many. One
 * inside another of those picked goes along with that one.
 */
export async function moveNotes(
	ws: string,
	noteIds: Iterable<string>,
	to: { subnotebookId: string | null; parentId?: string | null }
): Promise<MovedNotes> {
	const replica = replicaOf(ws);
	const above = to.parentId ? replica.note(to.parentId) : undefined;
	const parentId = above?.id ?? null;
	const subnotebookId = above ? above.subnotebookId : to.subnotebookId;
	const out = whatGoes(ws, noteIds);
	if (above) {
		// A note is never put inside itself.
		const live = replica.allNotes();
		const holds = (note: Note) =>
			above.id === note.id || under(live, note.id).some((p) => p.id === above.id);
		out.moved = out.moved.filter((note) => !holds(note));
		out.stayed = out.stayed.filter((note) => !holds(note));
	}
	if (out.moved.length)
		await engine.together(ws, () => {
			for (const note of out.moved) {
				const others = replica
					.withArchived(subnotebookId)
					.filter((p) => p.parentId === parentId && p.id !== note.id);
				put(ws, note, subnotebookId, { parent_id: parentId, sort_key: keyAfter(others) });
			}
		});
	return out;
}

/** Deletes a note and those under it, as one edit to undo. */
export function deleteNote(ws: string, noteId: string) {
	const replica = replicaOf(ws);
	const note = replica.note(noteId);
	if (!note) return Promise.resolve();
	return setDeleted(
		ws,
		'note',
		[note, ...under(replica.withArchived(note.subnotebookId), noteId)],
		rightNow()
	);
}

/**
 * Deletes notes, with everything under each: one step to undo, however many, and at
 * one time, so that the trash brings a note back with those under it. Locked ones stay.
 */
export async function deleteNotes(ws: string, noteIds: Iterable<string>): Promise<MovedNotes> {
	const replica = replicaOf(ws);
	const out = whatGoes(ws, noteIds);
	const rows = out.moved.flatMap((p) => [p, ...under(replica.withArchived(p.subnotebookId), p.id)]);
	if (rows.length) await setDeleted(ws, 'note', rows, rightNow());
	return out;
}

/**
 * Brings a note back from the trash: with those under it that were deleted
 * with it, the notes above it, and the subnotebook it is in, so it has somewhere
 * to be.
 */
export async function restoreNote(ws: string, noteId: string): Promise<void> {
	const replica = replicaOf(ws);
	const note = replica.note(noteId);
	if (!note?.deletedAt) return;
	const back = comeBack(replica.everyNote(note.subnotebookId), note, (p) => p.deletedAt);
	await engine.together(ws, () => {
		if (note.subnotebookId && replica.anySubnotebook(note.subnotebookId)?.deletedAt)
			void setSubnotebookDeleted(ws, note.subnotebookId, false);
		void setDeleted(ws, 'note', back, null);
	});
}

/** Pins notes to the top of their lists, or lets go of them, as one step to undo. */
export function pinNotes(ws: string, noteIds: string[], on: boolean): Promise<void> {
	const pinned_at = on ? rightNow() : null;
	return engine.together(ws, () => {
		for (const id of noteIds) void engine.mutate(ws, 'note', id, { pinned_at });
	});
}

/**
 * Puts notes away, with everything under each: out of the lists, and changed in nothing else.
 * All at one time, so that one brings back those that went with it. Gives the ones that went.
 */
export async function archiveNotes(ws: string, noteIds: Iterable<string>): Promise<Note[]> {
	const replica = replicaOf(ws);
	const tops = outermost(replica.allNotes(), noteIds).filter((p) => !p.archivedAt);
	const archived_at = rightNow();
	await engine.together(ws, () => {
		for (const top of tops)
			for (const p of [top, ...under(replica.withArchived(top.subnotebookId), top.id)])
				if (!p.archivedAt) void engine.mutate(ws, 'note', p.id, { archived_at });
	});
	return tops;
}

/** Takes a note out of the archive: with those that went with it, and those above it. */
export function unarchiveNote(ws: string, noteId: string): Promise<void> {
	const replica = replicaOf(ws);
	const note = replica.note(noteId);
	if (!note?.archivedAt) return Promise.resolve();
	const all = replica.withArchived(note.subnotebookId);
	return engine.together(ws, () => {
		for (const p of comeBack(all, note, (p) => p.archivedAt))
			void engine.mutate(ws, 'note', p.id, { archived_at: null });
	});
}

/** Gives a note an icon or an emoji, or, empty, the usual icon. */
export const setNoteIcon = (ws: string, noteId: string, icon: string): Promise<void> =>
	engine.mutate(ws, 'note', noteId, { icon });

// What a note is about: its other names, its picture and its fields

/** The names in a list, each once, as the server takes them. */
export function cleanNames(names: string[]): string[] {
	const out: string[] = [];
	for (const n of names) {
		const name = n.replace(/\s+/g, ' ').trim().slice(0, 200).trim();
		if (name && !out.includes(name)) out.push(name);
	}
	return out.slice(0, 50);
}

export function setAliases(ws: string, noteId: string, names: string[], opts?: EditOptions) {
	return engine.mutate(ws, 'note', noteId, { aliases: cleanNames(names) }, opts);
}

/** Gives a note one of its own files as its picture, or none. */
export function setPicture(ws: string, noteId: string, attachmentId: string | null) {
	return engine.mutate(ws, 'note', noteId, { picture_id: attachmentId });
}

export function setFieldValue(ws: string, fieldId: string, value: string, opts?: EditOptions) {
	return engine.mutate(ws, 'note_field', fieldId, { value }, opts);
}

export function renameField(ws: string, fieldId: string, name: string) {
	return engine.mutate(ws, 'note_field', fieldId, { name: name.trim() });
}

/** A field of a note's own, last. */
export async function addNoteField(
	ws: string,
	noteId: string,
	field: { name: string; kind: FieldKind }
): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'note_field', id, (replica) => ({
		note_id: noteId,
		field_id: null,
		name: field.name.trim(),
		kind: field.kind,
		value: '',
		sort_key: keyAfter(replica.noteFields(noteId)),
		deleted_at: null
	}));
	return id;
}

export function deleteNoteField(ws: string, fieldId: string, opts?: EditOptions) {
	return engine.mutate(ws, 'note_field', fieldId, { deleted_at: rightNow() }, opts);
}

/** The sort key that takes one of a list a step earlier (-1) or later (1), or null at an end. */
function keyStep(list: { id: string; sortKey: string }[], id: string, by: -1 | 1): string | null {
	const at = list.findIndex((x) => x.id === id);
	const to = at + by;
	if (at < 0 || to < 0 || to >= list.length) return null;
	const [before, after] = by < 0 ? [list[to - 1], list[to]] : [list[to], list[to + 1]];
	return keyIn(before?.sortKey ?? null, after?.sortKey ?? null);
}

export async function moveField(ws: string, noteId: string, fieldId: string, by: -1 | 1) {
	makeNote(noteId);
	const key = keyStep(replicaOf(ws).noteFields(noteId), fieldId, by);
	if (key) await engine.mutate(ws, 'note_field', fieldId, { sort_key: key });
}

/** How many of a template's tags a note has no room for. */
export function tagsLeftOut(ws: string, noteId: string, template: NoteTemplate): number {
	const had = replicaOf(ws).note(noteId)?.tags ?? [];
	const more = template.tags.filter((t) => !hasTag(had, t));
	return Math.max(0, had.length + more.length - MAX_TAGS);
}

/**
 * Has a note go by another template, or by none. It gets the fields and the tags it lacks.
 * What it says stays: only fields of the old one that were never filled in go.
 */
export function setNoteTemplate(ws: string, noteId: string, template: NoteTemplate | null) {
	makeNote(noteId);
	const replica = replicaOf(ws);
	const keep = new Set((template?.fields ?? []).map((f) => f.id));
	const had = replica.note(noteId)?.tags ?? [];
	const tags = joinTags(had, template?.tags ?? []);
	const empty = replica
		.noteFields(noteId)
		.filter((f) => f.fieldId && !f.value && !keep.has(f.fieldId));
	return engine.together(ws, () => {
		void engine.mutate(ws, 'note', noteId, {
			template_id: template?.id ?? null,
			...(tags.length > had.length ? { tags } : {})
		});
		// One may be filled in on another device by now.
		for (const f of empty) void deleteNoteField(ws, f.id, { ifBlank: true });
		if (template) addFields(ws, noteId, template.fields);
	});
}

// Templates

export type TemplateChange = Partial<
	Pick<NoteTemplate, 'name' | 'color' | 'fields' | 'body' | 'tags'>
>;

export async function createTemplate(ws: string, name: string): Promise<string> {
	const id = uuid();
	await engine.mutate(ws, 'note_template', id, (replica) => ({
		name: name.trim(),
		color: PALETTE[replica.templates().length % PALETTE.length],
		fields: [],
		body: '',
		sort_key: keyAfter(replica.templates()),
		deleted_at: null
	}));
	return id;
}

/** Changes a template. No note made from it changes. */
export function updateTemplate(ws: string, id: string, change: TemplateChange, opts?: EditOptions) {
	return engine.mutate(ws, 'note_template', id, { ...change }, opts);
}

export function deleteTemplate(ws: string, id: string) {
	return engine.mutate(ws, 'note_template', id, { deleted_at: rightNow() });
}

export async function moveTemplate(ws: string, id: string, by: -1 | 1) {
	const key = keyStep(replicaOf(ws).templates(), id, by);
	if (key) await engine.mutate(ws, 'note_template', id, { sort_key: key });
}

/** The live notes that go by each template, by its ID. */
export function notesByTemplate(notes: Note[]): Map<string, Note[]> {
	const out = new Map<string, Note[]>();
	for (const p of notes) {
		if (!p.templateId) continue;
		const list = out.get(p.templateId);
		if (list) list.push(p);
		else out.set(p.templateId, [p]);
	}
	return out;
}

/** Gives a template's new field, empty, to notes that go by it already. */
export function addFieldToNotes(ws: string, field: TemplateField, noteIds: string[]) {
	return engine.together(ws, () => {
		for (const id of noteIds) addFields(ws, id, [field]);
	});
}
