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

export interface DetailedNote extends ImportedNote {
	details?: NoteDetails;
}

/** What new notes of the source start from. */
export interface ImportedTemplate {
	name: string;
	body: JSONContent;
}

export interface DetailedNotes extends ImportedNotes {
	notes: DetailedNote[];
	templates?: ImportedTemplate[];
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
			for (const word of value.split(value.includes('\n') ? '\n' : ',')) {
				const tag = cleanTag(word);
				if (tag && !hasTag(tags, tag) && tags.length < MAX_TAGS) tags.push(tag);
			}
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
