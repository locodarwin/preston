// What a source says about a page beside its text: its other names, the kind
// of thing it is, and facts such as a character's age. A bible keeps them as a
// page's other names, its template and its fields (components/exchange/saveBible.ts).
import type { JSONContent } from '@tiptap/core';
import type { ImportedPage, ImportedPages } from '../book/types';
import type { FrontMatter } from './frontMatter';
import { cleanText } from './common';

export interface DetailField {
	name: string;
	value: string;
	/** The page of the import it names, by its path, when that is all it says. */
	link?: string;
}

export interface PageDetails {
	aliases: string[];
	/** What the source calls the kind of page: "Character". Empty when it does not say. */
	template: string;
	fields: DetailField[];
}

export interface DetailedPage extends ImportedPage {
	details?: PageDetails;
}

/** What new pages of the source start from. */
export interface ImportedTemplate {
	name: string;
	body: JSONContent;
}

export interface DetailedPages extends ImportedPages {
	pages: DetailedPage[];
	templates?: ImportedTemplate[];
}

const ALIASES = ['aliases', 'alias', 'other names'];
const TEMPLATE = ['template', 'type'];

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** [[A page]] or [[a page|shown so]], alone. A list's own brackets are off already. */
const LINK = /^\[{1,2}([^[\]|\n]{1,500})(?:\|[^[\]\n]{0,500})?\]{1,2}$/;

/** A page's details from what stands above its text, or undefined when that says none. */
export function detailsOf(
	front: FrontMatter,
	linkTo: (page: string) => string | null
): PageDetails | undefined {
	const out: PageDetails = { aliases: [], template: '', fields: [] };
	for (const [rawName, rawValue] of front.fields) {
		const name = oneLine(cleanText(rawName));
		const value = cleanText(rawValue).trim();
		const key = name.toLowerCase();
		if (!value || key === 'title') continue;
		if (ALIASES.includes(key)) out.aliases.push(...value.split('\n').map(oneLine).filter(Boolean));
		else if (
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
	return out.aliases.length || out.template || out.fields.length ? out : undefined;
}
