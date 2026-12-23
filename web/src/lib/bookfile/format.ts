// The Preston book file, version 1, as docs/book-file.md describes it: what its
// two kinds of JSON hold, and how they are read. A file comes from anywhere, so
// nothing in it is taken as it stands: a value that is not what it should be
// becomes its default, and a path stays inside the file.
import { SECTION_KINDS, SECTION_ROLES, type SectionKind, type SectionRole } from '../book/types';
import { cleanPath } from '../import/archive';
import { cleanText, ImportError } from '../import/common';
import {
	PROJECT_STATUSES,
	PROJECT_TYPES,
	type ProjectStatus,
	type ProjectType
} from '../sync/entities';
import { PALETTE, type PaletteColor } from '../theme/palette';
import type { Notice } from '../book/types';

export const FORMAT = 'preston-book';
export const VERSION = 1;
export const EXTENSION = '.preston.zip';
export const ABOUT_FILE = 'preston.json';
export const BOOK_FILE = 'book.json';

export interface About {
	format: typeof FORMAT;
	version: number;
	kind: 'book' | 'library';
	made: string;
	app: string;
	name: string;
	books: { id: string; name: string; folder: string }[];
	series: { id: string; name: string; description: string }[];
	/** The library's own files, of a library. */
	folders: FolderEntry[];
	files: FileEntry[];
	missing: { where: string; why: string }[];
}

export interface ProjectDetails {
	id: string;
	name: string;
	subtitle: string;
	author: string;
	type: ProjectType;
	status: ProjectStatus;
	language: string;
	description: string;
	color: PaletteColor | null;
	series: string | null;
	seriesNumber: string;
	archived: boolean;
}

export interface SectionEntry {
	id: string;
	parent: string | null;
	kind: SectionKind;
	role: SectionRole;
	title: string;
	synopsis: string;
	numbered: boolean;
	included: boolean;
	markdown: string;
	/** Its text with every mark; null for one with no text. */
	text: string | null;
	sha256: string;
}

export interface FolderEntry {
	id: string;
	parent: string | null;
	name: string;
}
export interface FileEntry {
	id: string;
	folder: string | null;
	name: string;
	mime: string;
	path: string;
}

export interface BookEntry {
	project: ProjectDetails;
	sections: SectionEntry[];
	/** The path of each picture, by the address the text has for it. */
	pictures: Record<string, string>;
	folders: FolderEntry[];
	files: FileEntry[];
}

type Loose = Record<string, unknown>;
const MOST_ROWS = 50_000;

const object = (v: unknown): Loose =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Loose) : {};
const list = (v: unknown): Loose[] =>
	Array.isArray(v) ? v.slice(0, MOST_ROWS).map((x) => object(x)) : [];
/** Text of a line, and of several, no longer than the server takes. */
const line = (v: unknown, most: number): string =>
	typeof v === 'string'
		? [
				...cleanText(v.slice(0, most * 4))
					.replace(/\s+/g, ' ')
					.trim()
			]
				.slice(0, most)
				.join('')
		: '';
const lines = (v: unknown, most: number): string =>
	typeof v === 'string' ? [...cleanText(v.slice(0, most * 4))].slice(0, most).join('') : '';
const id = (v: unknown): string => (typeof v === 'string' && v.length <= 100 ? v : '');
const path = (v: unknown): string => (typeof v === 'string' ? (cleanPath(v) ?? '') : '');
const one = <T extends string>(all: readonly T[], v: unknown, otherwise: T): T =>
	all.includes(v as T) ? (v as T) : otherwise;

function parse(text: string): Loose {
	try {
		return object(JSON.parse(text));
	} catch {
		throw new ImportError('That file is damaged, so it could not be read.');
	}
}

const foldersOf = (v: unknown): FolderEntry[] =>
	list(v)
		.map((f) => ({ id: id(f.id), parent: id(f.parent) || null, name: line(f.name, 255) }))
		.filter((f) => f.id);
const filesOf = (v: unknown): FileEntry[] =>
	list(v)
		.map((f) => ({
			id: id(f.id),
			folder: id(f.folder) || null,
			name: line(f.name, 255).replace(/[/\\]/g, '-') || 'File',
			mime:
				typeof f.mime === 'string' && /^[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(f.mime)
					? f.mime
					: 'application/octet-stream',
			path: path(f.path)
		}))
		.filter((f) => f.id && f.path);

export function readAbout(text: string): About {
	const raw = parse(text);
	if (raw.format !== FORMAT) throw new ImportError('That is not a Preston book file.');
	const version = typeof raw.version === 'number' ? raw.version : 0;
	if (!Number.isInteger(version) || version < 1)
		throw new ImportError('That file is damaged, so it could not be read.');
	if (version > VERSION)
		throw new ImportError(
			'That file was made by a newer version of Preston. Update this one to open it.'
		);
	return {
		format: FORMAT,
		version,
		kind: raw.kind === 'library' ? 'library' : 'book',
		made: line(raw.made, 40),
		app: line(raw.app, 40),
		name: line(raw.name, 200),
		books: list(raw.books)
			.map((b) => ({
				id: id(b.id),
				name: line(b.name, 200) || 'Untitled',
				folder: path(b.folder)
			}))
			.filter((b) => b.id && b.folder),
		series: list(raw.series)
			.map((s) => ({
				id: id(s.id),
				name: line(s.name, 200),
				description: lines(s.description, 10_000)
			}))
			.filter((s) => s.id && s.name),
		folders: foldersOf(raw.folders),
		files: filesOf(raw.files),
		missing: list(raw.missing).map((m) => ({ where: line(m.where, 300), why: line(m.why, 300) }))
	};
}

function language(v: unknown): string {
	try {
		return typeof v === 'string' && v && v.length <= 35 ? new Intl.Locale(v).toString() : '';
	} catch {
		return '';
	}
}

export function readBook(text: string): BookEntry {
	const raw = parse(text);
	const p = object(raw.project);
	return {
		project: {
			id: id(p.id),
			name: line(p.name, 200) || 'Untitled',
			subtitle: line(p.subtitle, 300),
			author: line(p.author, 200),
			type: one(PROJECT_TYPES, p.type, 'other'),
			status: one(PROJECT_STATUSES, p.status, 'drafting'),
			language: language(p.language),
			description: lines(p.description, 10_000),
			color: PALETTE.find((c) => c === p.color) ?? null,
			series: id(p.series) || null,
			seriesNumber: line(p.seriesNumber, 20),
			archived: p.archived === true
		},
		sections: list(raw.sections)
			.map((s) => ({
				id: id(s.id),
				parent: id(s.parent) || null,
				kind: one(SECTION_KINDS, s.kind, 'scene'),
				role: one(SECTION_ROLES, s.role, ''),
				title: line(s.title, 300),
				synopsis: lines(s.synopsis, 10_000),
				numbered: s.numbered !== false,
				included: s.included !== false,
				markdown: path(s.markdown),
				text: path(s.text) || null,
				sha256: typeof s.sha256 === 'string' ? s.sha256.slice(0, 64) : ''
			}))
			.filter((s) => s.id),
		pictures: Object.fromEntries(
			Object.entries(object(raw.pictures))
				.slice(0, MOST_ROWS)
				.map(([src, at]) => [src, path(at)])
				.filter(([, at]) => at)
		),
		folders: foldersOf(raw.folders),
		files: filesOf(raw.files)
	};
}

export const missingOf = (notices: Notice[]) =>
	notices.map((n) => ({ where: n.where, why: n.message }));
