// The synced entities, mirroring server/internal/syncer/entities.go. The
// app's creates send only the fields they set: the device that makes a row
// fills in DEFAULTS, other devices hold the fields sent (the converters in
// replica.svelte.ts default the rest) until a bootstrap reads the whole row,
// which the database filled with the same defaults. A create through the
// REST API logs every field. entities.spec.ts holds
// DEFAULTS to the defaults the API's reference states.

import type { Filter } from '../find/match';
import { hashId } from '../hashid';

/**
 * The version of the synced entities, sent with every push and equal to
 * Schema in entities.go. A server of another version refuses the push
 * with update_required, and the app keeps its edits until it reloads.
 * Raising it needs an upgrade step in outbox.ts for the edits kept.
 */
export const SYNC_SCHEMA = 1;

export type Entity =
	| 'subnotebook'
	| 'note_template'
	| 'note'
	| 'note_update'
	| 'note_thread'
	| 'note_comment'
	| 'note_attachment'
	| 'note_field'
	| 'note_drawing'
	| 'drawing_shape'
	| 'folder'
	| 'file'
	| 'file_version'
	| 'note_file'
	| 'dictionary_word'
	| 'saved_search'
	| 'favorite'
	| 'notebook_theme';
export type Values = Record<string, unknown>;

/** Fields that hold a list of which two people may each change their own part (Op.was). */
export const LISTS: Partial<Record<Entity, string[]>> = {
	note: ['aliases', 'tags'],
	note_template: ['fields', 'tags']
};

/** Fields with words of which two people may each write their own (Op.was): `words` in entities.go. */
const WORDS: Partial<Record<Entity, string[]>> = {
	subnotebook: ['name', 'description'],
	note: ['title'],
	note_template: ['name', 'body'],
	note_drawing: ['name'],
	drawing_shape: ['text']
};
/** Whether a field of a row is one: of a note's fields, those with text. */
export const isWords = (entity: Entity, name: string, values: Values): boolean =>
	entity === 'note_field'
		? name === 'value' && (values.kind === 'short_text' || values.kind === 'long_text')
		: !!WORDS[entity]?.includes(name);

/** What a new row of each entity holds, parents before what hangs off them. */
export const DEFAULTS: Record<Entity, Values> = {
	subnotebook: {
		name: '',
		description: '',
		color: 'blue',
		// An emoji or the name of an icon (icons.ts), or empty for the usual one.
		icon: '',
		// How its notes are listed (noteOrder.ts).
		sort_by: 'hand',
		language: 'en-US',
		sort_key: '',
		archived_at: null,
		// Whose it is and whether it is hidden from the rest of the notebook.
		// The server alone sets them, and tells the device that made the subnotebook.
		owner_id: null,
		private: false,
		deleted_at: null
	},
	// What a new note can start from. Guests never receive one.
	note_template: {
		name: '',
		color: 'blue',
		fields: [],
		body: '',
		tags: [],
		sort_key: '',
		deleted_at: null
	},
	// A note is in a subnotebook, or in one person's Unfiled: exactly one of
	// subnotebook_id and unfiled_by is set, and nobody but that person receives an
	// unfiled one.
	note: {
		subnotebook_id: null,
		unfiled_by: null,
		parent_id: null,
		// Required: who made it.
		created_by: '',
		// Who last changed it, as the server says; null until it has.
		changed_by: null,
		// The day a daily note is of, as 2026-12-22 (lib/daily).
		day: null,
		template_id: null,
		title: '',
		body: '',
		aliases: [],
		// A device's copy from before there were tags has notes without them (engine.mutate).
		tags: [],
		icon: '',
		picture_id: null,
		sort_key: '',
		deleted_at: null,
		// At the top of its list, and out of all of them.
		pinned_at: null,
		archived_at: null,
		// A lock against accidents (noteLock.ts): who locked it, and when.
		locked_by: null,
		locked_at: null
	},
	// One Yjs update to a note's body, as base64 (docs.ts).
	note_update: { note_id: '', data: '', deleted_at: null },
	note_thread: {
		note_id: '',
		created_by: '',
		quote: '',
		anchor: '',
		resolved_at: null,
		deleted_at: null
	},
	note_comment: {
		note_id: '',
		thread_id: '',
		author_id: '',
		body: '',
		edited_at: null,
		deleted_at: null
	},
	note_attachment: {
		note_id: '',
		filename: '',
		mime: '',
		size: 0,
		storage_key: '',
		uploaded_by: '',
		deleted_at: null
	},
	// A field on a note, one row each, so that two people filling in
	// different ones both keep their words.
	note_field: {
		note_id: '',
		field_id: null,
		name: '',
		// Required: what it holds.
		kind: 'short_text',
		value: '',
		sort_key: '',
		deleted_at: null
	},
	note_drawing: {
		note_id: '',
		name: '',
		grid: true,
		snap: true,
		made_by: '',
		deleted_at: null
	},
	drawing_shape: {
		note_id: '',
		drawing_id: '',
		kind: 'rect',
		box: { x: 0, y: 0, w: 0, h: 0 },
		points: null,
		text: '',
		style: {},
		from_id: null,
		to_id: null,
		image_id: null,
		sort_key: '',
		deleted_at: null
	},
	// Files (lib/files.ts): folders and files of the notebook (subnotebook_id
	// null) and of each subnotebook, a file's bytes in its versions, and the
	// links notes make to files.
	folder: { subnotebook_id: null, parent_id: null, name: '', made_by: '', deleted_at: null },
	file: {
		subnotebook_id: null,
		folder_id: null,
		name: '',
		uploaded_by: '',
		deleted_at: null,
		// Held by one person while they change it elsewhere (checkout.ts).
		checked_out_by: null,
		checked_out_at: null
	},
	file_version: {
		file_id: '',
		number: 1,
		mime: '',
		size: 0,
		storage_key: '',
		uploaded_by: '',
		deleted_at: null
	},
	note_file: { note_id: '', file_id: '', added_by: '', deleted_at: null },
	// A word the spell checker accepts, in a person's own list, a subnotebook's or,
	// with neither, the notebook's. Nobody but that person receives one of their
	// own list, and guests none of the notebook's.
	dictionary_word: {
		user_id: null,
		subnotebook_id: null,
		word: '',
		ignored: false,
		deleted_at: null
	},
	// A search someone keeps under a name (lib/sync/searches.ts), which only they receive.
	saved_search: {
		user_id: '',
		name: '',
		query: '',
		filters: [],
		sort_key: '',
		deleted_at: null
	},
	// A note or a subnotebook someone keeps at hand (lib/sync/favorites.ts), which only they receive.
	favorite: {
		user_id: '',
		note_id: null,
		subnotebook_id: null,
		sort_key: '',
		deleted_at: null
	},
	// A theme the notebook offers (lib/theme/notebookThemes.svelte.ts).
	notebook_theme: {
		name: '',
		body: {},
		source_id: null,
		suggested_at: null,
		published_by: null,
		published_at: null,
		sort_key: '',
		deleted_at: null
	}
};

/** How a subnotebook's notes can be listed; server/internal/syncer/entities.go has the same. */
export const SORTS = ['hand', 'name', 'changed', 'made'] as const;
export type SortBy = (typeof SORTS)[number];

/** What notes and files are filed in. */
export interface Subnotebook {
	id: string;
	name: string;
	description: string;
	color: string;
	/** An emoji or the name of an icon, or empty for the usual one. */
	icon: string;
	/** How its notes are listed. */
	sortBy: SortBy;
	/** A BCP 47 tag, such as "en-US", or empty. */
	language: string;
	sortKey: string;
	archivedAt: string | null;
	/** Whose it is, or null until the server says. */
	ownerId: string | null;
	/** Whether only those who are in it themselves see it. */
	private: boolean;
	deletedAt: string | null;
}

export const FIELD_KINDS = [
	'short_text',
	'long_text',
	'number',
	'date',
	'choice',
	'link',
	'picture'
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** A field that a note made from a template starts with. */
export interface TemplateField {
	/** Names the field in the notes' values, and is never used for another. */
	id: string;
	name: string;
	/** Never changes for an id. */
	kind: FieldKind;
	choices?: string[];
}

/** What a new note can start from. Changing one changes no note. */
export interface NoteTemplate {
	id: string;
	name: string;
	color: string;
	fields: TemplateField[];
	body: string;
	/** The tags a note made from it starts with. */
	tags: string[];
	sortKey: string;
	deletedAt: string | null;
}

/** A field on a note, with its name and kind as they were when it got it. */
export interface NoteField {
	id: string;
	noteId: string;
	/** The template's field it is, or null for one of the note's own. */
	fieldId: string | null;
	name: string;
	kind: FieldKind;
	/** As text, whatever the kind: a link holds a note's ID. */
	value: string;
	sortKey: string;
}

/** A word the spell checker accepts, in one list: a person's, a subnotebook's, or the notebook's when it has neither. */
export interface DictionaryWord {
	id: string;
	userId: string | null;
	subnotebookId: string | null;
	word: string;
	/** True for a word to pass over, rather than one to learn. */
	ignored: boolean;
}

/** A search kept under a name: what was typed, and what was picked beside it. */
export interface SavedSearch {
	id: string;
	name: string;
	query: string;
	filters: Filter[];
	sortKey: string;
}

/** Something this person keeps at hand: a note or a subnotebook, which may be gone by now. */
export interface Favorite {
	id: string;
	noteId: string | null;
	subnotebookId: string | null;
	sortKey: string;
}

/**
 * A note of a subnotebook, or of its owner's Unfiled while subnotebookId is null, at
 * the top there or under another note of the same place.
 */
export interface Note {
	id: string;
	subnotebookId: string | null;
	/** Whose Unfiled it is in, which is whoever this device is signed in as; null in a subnotebook. */
	unfiledBy: string | null;
	parentId: string | null;
	createdBy: string;
	/** When it was made. */
	createdAt: string;
	templateId: string | null;
	/** The day it is this person's daily note of, as 2026-12-22, or null. */
	day: string | null;
	/** As it was given, often empty: noteName.ts says what the note is called. */
	title: string;
	/** The note as Markdown, rendered by the server from its live document. */
	body: string;
	/** Other names for what the note is about. */
	aliases: string[];
	/** Its tags, each once whatever its capitals (tags.ts). */
	tags: string[];
	/** An emoji or the name of an icon, or empty for the usual one. */
	icon: string;
	/** Its picture, one of its own attachments. */
	pictureId: string | null;
	sortKey: string;
	deletedAt: string | null;
	/** When it was pinned to the top of its list, or null. */
	pinnedAt: string | null;
	/** When it was put away, or null while it is in its list. */
	archivedAt: string | null;
	/** Who locked the note against changes, or null while it is not locked. */
	lockedBy: string | null;
	/** When it was locked. */
	lockedAt: string | null;
}

/**
 * A theme a notebook offers: a copy of one of its publisher's own
 * themes, under a name of its own. The one suggested to everyone is the
 * one suggested last.
 */
export interface NotebookTheme {
	id: string;
	name: string;
	/** The theme document as stored; read it with notebookDoc. */
	body: unknown;
	/** The publisher's own theme it is a copy of, for Update from my theme. */
	sourceId: string | null;
	suggestedAt: string | null;
	publishedBy: string | null;
	publishedAt: string | null;
	sortKey: string;
}

/** Comments pinned to some words of a note. */
export interface NoteThread {
	id: string;
	noteId: string;
	createdBy: string;
	/** The words it was pinned to. */
	quote: string;
	/** Where it is pinned in the note's live document, or empty to go by its words. */
	anchor: string;
	resolvedAt: string | null;
	createdAt: string;
}

/** A comment in a thread on a note. */
export interface NoteComment {
	id: string;
	threadId: string;
	authorId: string;
	body: string;
	editedAt: string | null;
	createdAt: string;
}

/** A file on a note. */
export interface Attachment {
	id: string;
	noteId: string;
	filename: string;
	mime: string;
	size: number;
	uploadedBy: string;
}

/** A folder in Files: a subnotebook's (subnotebookId) or Notebook Files' (null). */
export interface Folder {
	id: string;
	subnotebookId: string | null;
	parentId: string | null;
	name: string;
	madeBy: string;
	deletedAt: string | null;
}

/** One upload of a file's bytes; the newest live one is the file's. */
export interface FileVersion {
	id: string;
	fileId: string;
	number: number;
	mime: string;
	size: number;
	uploadedBy: string;
	/** When it was uploaded, from the server's clock. */
	at: string;
}

/** A file in Files, with its current version (null if none came in). */
export interface StoredFile {
	id: string;
	subnotebookId: string | null;
	folderId: string | null;
	name: string;
	uploadedBy: string;
	deletedAt: string | null;
	current: FileVersion | null;
	/** Who has it checked out, or null: only they add versions until they check it in. */
	checkedOutBy: string | null;
	/** When it was checked out. */
	checkedOutAt: string | null;
}

/**
 * The ID of a row that stands for a pair (a file linked to a note): a hash
 * of the two IDs in order, so the same pair makes the same row on every
 * device, and nobody can choose two IDs of their own that make another's.
 * server/internal/ids holds the same, and ids_test.go and entities.spec.ts
 * the same answers. workedids.ts has what each entity's IDs are made from.
 */
export function pairId(a: string, b: string): string {
	return a && b ? hashId(`${a}/${b}`) : '';
}
