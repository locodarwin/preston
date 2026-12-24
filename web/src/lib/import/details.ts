// What a source says about a note beside its text: its other names, its tags, the
// kind of thing it is, and facts such as an age or an address, for a note's other
// names, its tags, its template and its fields.
import type { JSONContent } from '@tiptap/core';
import type { FrontMatter } from './frontMatter';
import { cleanText } from './common';
import { hasTag, MAX_TAGS } from '../tags';
import { cleanTag } from '../tagWords';
import type { ImportedNote, ImportedNotes } from './types';

export interface DetailField {
	name: string;
	value: string;
	/** The note of the import it names, by its path, when that is all it says. */
	link?: string;
}

export interface NoteDetails {
	aliases: string[];
	/** Its tags, as Preston has them (tags.ts). */
	tags?: string[];
	/** What the source calls the kind of note: "Person". Empty when it does not say. */
	template: string;
	fields: DetailField[];
}

/** What a source says of a note that is not in its text. */
export interface About {
	title?: string;
	tags?: string[];
	/** When it was made and last changed, as the server writes times. */
	made?: string;
	changed?: string;
	pinned?: boolean;
	archived?: boolean;
}

export interface DetailedNote extends ImportedNote, Omit<About, 'title' | 'tags'> {
	details?: NoteDetails;
	/** The subnotebook it is in, where the source has more than one. */
	place?: string;
	/** Files on it that its text doesn't show, by their names among the import's. */
	attached?: string[];
}

/** A file that no note has, for Files. */
export interface LooseFile {
	path: string;
	mime: string;
	bytes: Uint8Array;
}

/** A drawing of an app that draws as this one does. */
export interface ImportedDrawing {
	/** What the text calls it: import-drawing:<id>. */
	id: string;
	fields: Record<string, unknown>;
	shapes: { id: string; fields: Record<string, unknown> }[];
	/** The files its pictures show, by the IDs its shapes have for them. */
	pictures: Map<string, string>;
}

/** Tags without those that are there already, as Preston has them. */
export function addTags(to: string[], words: string[]) {
	for (const word of words) {
		const tag = cleanTag(word.replace(/^#/, ''));
		if (tag && !hasTag(to, tag) && to.length < MAX_TAGS) to.push(tag);
	}
}

const MADE =
	/^(?:created?(?:[ _-]?(?:at|time|date|on))?|date(?:[ _-]?created)?|creation[ _-]?date)$/i;
const CHANGED =
	/^(?:updated?(?:[ _-]?(?:at|time|date|on))?|modified|last[ _-]?(?:mod|modified|updated|edited)(?:[ _-]?(?:at|time))?|date[ _-]?(?:modified|updated))$/i;

/** A time as the server writes it, or undefined for what is none. */
export function timeOf(value: string | number): string | undefined {
	const at = new Date(value);
	const year = at.getFullYear();
	return year > 1970 && year < 2100 ? at.toISOString() : undefined;
}

/** Takes the times a note was made and changed out of its front matter. */
export function timesOf(front: FrontMatter): Pick<About, 'made' | 'changed'> {
	const out: Pick<About, 'made' | 'changed'> = {};
	front.fields = front.fields.filter(([name, value]) => {
		const key = MADE.test(name) ? 'made' : CHANGED.test(name) ? 'changed' : null;
		const at = key && /\d{4}/.test(value) ? timeOf(value) : undefined;
		if (!key || !at || out[key]) return true;
		out[key] = at;
		return false;
	});
	return out;
}

/** What new notes of the source start from. */
export interface ImportedTemplate {
	name: string;
	body: JSONContent;
}

export interface DetailedNotes extends ImportedNotes {
	notes: DetailedNote[];
	templates?: ImportedTemplate[];
	loose?: LooseFile[];
	drawings?: ImportedDrawing[];
}

const ALIASES = ['aliases', 'alias', 'other names'];
const TAGS = ['tags', 'tag', 'keywords'];
const TEMPLATE = ['template', 'type'];

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** [[A note]] or [[a note|shown so]], alone. A list's own brackets are off already. */
const LINK = /^\[{1,2}([^[\]|\n]{1,500})(?:\|[^[\]\n]{0,500})?\]{1,2}$/;

/** A note's details from what stands above its text, or undefined when that says none. */
export function detailsOf(
	front: FrontMatter,
	linkTo: (note: string) => string | null
): NoteDetails | undefined {
	const out: NoteDetails = { aliases: [], template: '', fields: [] };
	for (const [rawName, rawValue] of front.fields) {
		const name = oneLine(cleanText(rawName));
		const value = cleanText(rawValue).trim();
		const key = name.toLowerCase();
		if (!value || key === 'title') continue;
		if (ALIASES.includes(key)) out.aliases.push(...value.split('\n').map(oneLine).filter(Boolean));
		else if (TAGS.includes(key)) {
			// A list, or one line with commas.
			const tags = (out.tags ??= []);
			addTags(tags, value.split(value.includes('\n') ? '\n' : /,|\s+(?=#)/));
		} else if (
			TEMPLATE.includes(key) &&
			!out.template &&
			!value.includes('\n') &&
			value.length <= 200
		)
			out.template = oneLine(value);
		else {
			const to = LINK.exec(value)?.[1].trim();
			const link = to ? linkTo(to) : null;
			out.fields.push(link ? { name, value: to!, link } : { name, value });
		}
	}
	return out.aliases.length || out.tags?.length || out.template || out.fields.length
		? out
		: undefined;
}
