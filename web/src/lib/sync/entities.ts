// The synced entities, mirroring server/internal/syncer/entities.go. The
// app's creates send only the fields they set: the device that makes a row
// fills in DEFAULTS, other devices hold the fields sent (the converters in
// replica.svelte.ts default the rest) until a bootstrap reads the whole row,
// which the database filled with the same defaults. A create through the
// REST API logs every field. entities.spec.ts holds
// DEFAULTS to the defaults the API's reference states.

import type { SectionKind, SectionRole } from '../book/types';
import { hashId } from '../hashid';

/**
 * The version of the synced entities, sent with every push and equal to
 * Schema in entities.go. A server of another version refuses the push
 * with update_required, and the app keeps its edits until it reloads.
 * Raising it needs an upgrade step in outbox.ts for the edits kept.
 */
export const SYNC_SCHEMA = 1;

export type Entity =
	| 'series'
	| 'project'
	| 'section'
	| 'section_update'
	| 'space'
	| 'space_link'
	| 'page_template'
	| 'page'
	| 'page_update'
	| 'page_thread'
	| 'page_comment'
	| 'page_attachment'
	| 'page_field'
	| 'page_drawing'
	| 'drawing_shape'
	| 'folder'
	| 'file'
	| 'file_version'
	| 'page_file'
	| 'jot'
	| 'dictionary_word'
	| 'draft'
	| 'library_theme';
export type Values = Record<string, unknown>;

/** What a new row of each entity holds, parents before what hangs off them. */
export const DEFAULTS: Record<Entity, Values> = {
	// An optional group of projects. Guests never receive one.
	series: { name: '', description: '', sort_key: '', deleted_at: null },
	project: {
		name: '',
		subtitle: '',
		author_name: '',
		// Required: whoever makes a project picks one.
		type: 'other',
		status: 'drafting',
		language: 'en-US',
		description: '',
		color: 'blue',
		series_id: null,
		series_number: '',
		sort_key: '',
		archived_at: null,
		// Whose it is and whether it is hidden from the rest of the library.
		// The server alone sets them, and tells the device that made the project.
		owner_id: null,
		private: false,
		deleted_at: null
	},
	// A part, chapter, scene, or page of front or back matter: one tree in
	// each project. body is Markdown the server writes from the live document.
	section: {
		project_id: '',
		parent_id: null,
		kind: 'scene',
		role: '',
		title: '',
		synopsis: '',
		body: '',
		numbered: true,
		included: true,
		sort_key: '',
		deleted_at: null
	},
	// One Yjs update to a section's body, as base64 (docs.ts).
	section_update: { section_id: '', data: '', deleted_at: null },
	// The bible or the notes of a project or a series: a tree of pages. Its
	// ID is worked out from its owner and kind (spaces.ts).
	space: {
		// Required: which of the two it is.
		kind: 'bible',
		project_id: null,
		series_id: null,
		name: '',
		moved_to_id: null,
		deleted_at: null
	},
	// Another project or series that uses a bible. Guests never receive one.
	space_link: { space_id: '', project_id: null, series_id: null, deleted_at: null },
	// What a new page can start from. Guests never receive one.
	page_template: {
		name: '',
		color: 'blue',
		recognized: false,
		fields: [],
		body: '',
		sort_key: '',
		deleted_at: null
	},
	page: {
		space_id: '',
		parent_id: null,
		template_id: null,
		title: '',
		body: '',
		aliases: [],
		recognized: null,
		picture_id: null,
		sort_key: '',
		deleted_at: null,
		// A lock against accidents (pageLock.ts): who locked it, and when.
		locked_by: null,
		locked_at: null
	},
	// One Yjs update to a page's body, as a section_update is to a section's.
	page_update: { page_id: '', data: '', deleted_at: null },
	page_thread: {
		page_id: '',
		created_by: '',
		quote: '',
		anchor: '',
		resolved_at: null,
		deleted_at: null
	},
	page_comment: {
		page_id: '',
		thread_id: '',
		author_id: '',
		body: '',
		edited_at: null,
		deleted_at: null
	},
	page_attachment: {
		page_id: '',
		filename: '',
		mime: '',
		size: 0,
		storage_key: '',
		uploaded_by: '',
		deleted_at: null
	},
	// A field on a page, one row each, so that two people filling in
	// different ones both keep their words.
	page_field: {
		page_id: '',
		field_id: null,
		name: '',
		// Required: what it holds.
		kind: 'short_text',
		value: '',
		sort_key: '',
		deleted_at: null
	},
	page_drawing: {
		page_id: '',
		name: '',
		grid: true,
		snap: true,
		made_by: '',
		deleted_at: null
	},
	drawing_shape: {
		page_id: '',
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
	// Files (lib/files.ts): folders and files of the library (project_id
	// null) and of each project, a file's bytes in its versions, and the
	// links pages make to files.
	folder: { project_id: null, parent_id: null, name: '', made_by: '', deleted_at: null },
	file: {
		project_id: null,
		folder_id: null,
		name: '',
		uploaded_by: '',
		// Whether it is a picture in the text, which whoever reads the text
		// sees. The server alone sets it.
		in_text: false,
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
	page_file: { page_id: '', file_id: '', added_by: '', deleted_at: null },
	// A quick note. Nobody but its writer receives it.
	jot: { project_id: null, created_by: '', body: '', sort_key: '', deleted_at: null },
	// A word the spell checker accepts, in a person's own list, a project's or
	// a series'. Nobody but that person receives one of their own list.
	dictionary_word: {
		user_id: null,
		project_id: null,
		series_id: null,
		word: '',
		ignored: false,
		deleted_at: null
	},
	// A whole book as it was at one moment (lib/drafts). The server makes the
	// row, and what is in the draft does not sync.
	draft: {
		project_id: '',
		name: '',
		note: '',
		created_by: '',
		made_at: '',
		words: 0,
		sections: 0,
		book: {},
		automatic: false,
		deleted_at: null
	},
	// A theme the library offers (lib/theme/libraryThemes.svelte.ts).
	library_theme: {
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

export const PROJECT_TYPES = [
	'novel',
	'novella',
	'short_story',
	'collection',
	'memoir',
	'nonfiction',
	'essay',
	'poetry',
	'screenplay',
	'stage_play',
	'comic',
	'other'
] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];

export const PROJECT_STATUSES = [
	'idea',
	'planning',
	'drafting',
	'revising',
	'finished',
	'published'
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** One piece of work, with a type chosen when it is made. */
export interface Project {
	id: string;
	name: string;
	subtitle: string;
	authorName: string;
	type: ProjectType;
	status: ProjectStatus;
	/** A BCP 47 tag, such as "en-US". */
	language: string;
	description: string;
	color: string;
	/** The series it is in, or null. A guest may not have the series. */
	seriesId: string | null;
	/** Its place in the series as written: text, so "2.5" works. */
	seriesNumber: string;
	sortKey: string;
	archivedAt: string | null;
	deletedAt: string | null;
}

export interface Series {
	id: string;
	name: string;
	description: string;
	sortKey: string;
	deletedAt: string | null;
}

/** A part, chapter, scene, or page of front or back matter. */
export interface Section {
	id: string;
	projectId: string;
	parentId: string | null;
	kind: SectionKind;
	role: SectionRole;
	title: string;
	synopsis: string;
	/** The text as Markdown, rendered by the server from its live document. */
	body: string;
	/** Whether a chapter or part takes a number. */
	numbered: boolean;
	/** False leaves the section, and everything in it, out of exports. */
	included: boolean;
	sortKey: string;
	deletedAt: string | null;
}

export const SPACE_KINDS = ['bible', 'notes'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** The bible or the notes of a project or of a series, one of the two. */
export interface Space {
	id: string;
	kind: SpaceKind;
	projectId: string | null;
	seriesId: string | null;
	/** A name of its own, or empty to go by its kind. */
	name: string;
	/** The series' space its pages went to, or null. New pages go there too. */
	movedToId: string | null;
	deletedAt: string | null;
}

/** A project or a series that uses a bible of another's. */
export interface SpaceLink {
	id: string;
	spaceId: string;
	projectId: string | null;
	seriesId: string | null;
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

/** A field that a page made from a template starts with. */
export interface TemplateField {
	/** Names the field in the pages' values, and is never used for another. */
	id: string;
	name: string;
	/** Never changes for an id. */
	kind: FieldKind;
	choices?: string[];
}

/** What a new page can start from. Changing one changes no page. */
export interface PageTemplate {
	id: string;
	name: string;
	color: string;
	/** Whether the names of its pages are picked out in the text of the books. */
	recognized: boolean;
	fields: TemplateField[];
	body: string;
	sortKey: string;
	deletedAt: string | null;
}

/** A field on a page, with its name and kind as they were when it got it. */
export interface PageField {
	id: string;
	pageId: string;
	/** The template's field it is, or null for one of the page's own. */
	fieldId: string | null;
	name: string;
	kind: FieldKind;
	/** As text, whatever the kind: a link holds a page's ID. */
	value: string;
	sortKey: string;
}

/** A quick note, for whoever wrote it alone. */
export interface Jot {
	id: string;
	projectId: string | null;
	createdBy: string;
	body: string;
	sortKey: string;
	deletedAt: string | null;
}

/** A word the spell checker accepts, in one list: a person's, a project's or a series'. */
export interface DictionaryWord {
	id: string;
	userId: string | null;
	projectId: string | null;
	seriesId: string | null;
	word: string;
	/** True for a word to pass over, rather than one to learn. */
	ignored: boolean;
}

/** A page of a space, at its top level or under another page of it. */
export interface Page {
	id: string;
	spaceId: string;
	parentId: string | null;
	templateId: string | null;
	title: string;
	/** The page as Markdown, rendered by the server from its live document. */
	body: string;
	/** Other names for what the page is about. */
	aliases: string[];
	/** Whether its names are picked out in the books, or null to go by its template. */
	recognized: boolean | null;
	/** Its picture, one of its own attachments. */
	pictureId: string | null;
	sortKey: string;
	deletedAt: string | null;
	/** Who locked the page against changes, or null while it is not locked. */
	lockedBy: string | null;
	/** When it was locked. */
	lockedAt: string | null;
}

/**
 * A theme a library offers: a copy of one of its publisher's own
 * themes, under a name of its own. The one suggested to everyone is the
 * one suggested last.
 */
export interface LibraryTheme {
	id: string;
	name: string;
	/** The theme document as stored; read it with libraryDoc. */
	body: unknown;
	/** The publisher's own theme it is a copy of, for Update from my theme. */
	sourceId: string | null;
	suggestedAt: string | null;
	publishedBy: string | null;
	publishedAt: string | null;
	sortKey: string;
}

/** Comments pinned to some words of a page. */
export interface PageThread {
	id: string;
	pageId: string;
	createdBy: string;
	/** The words it was pinned to. */
	quote: string;
	/** Where it is pinned in the page's live document, or empty to go by its words. */
	anchor: string;
	resolvedAt: string | null;
	createdAt: string;
}

/** A comment in a thread on a page. */
export interface PageComment {
	id: string;
	threadId: string;
	authorId: string;
	body: string;
	editedAt: string | null;
	createdAt: string;
}

/** A file on a page. */
export interface Attachment {
	id: string;
	pageId: string;
	filename: string;
	mime: string;
	size: number;
	uploadedBy: string;
}

/** A folder in Files: a project's (projectId) or Library Files' (null). */
export interface Folder {
	id: string;
	projectId: string | null;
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
	projectId: string | null;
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
 * The ID of a row that stands for a pair (a file linked to a page): a hash
 * of the two IDs in order, so the same pair makes the same row on every
 * device, and nobody can choose two IDs of their own that make another's.
 * server/internal/ids holds the same, and ids_test.go and entities.spec.ts
 * the same answers. spaces.ts has what each entity's IDs are made from.
 */
export function pairId(a: string, b: string): string {
	return a && b ? hashId(`${a}/${b}`) : '';
}
