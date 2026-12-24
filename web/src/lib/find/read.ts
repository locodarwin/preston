// What of a note is searched, folded: its name and other names, its tags as
// #house/roof, its fields, and its text as it reads. The server reads the same
// (server/internal/find/read.go).
import { eachLine, noteName, squeeze, titled } from '../noteName';
import { fold } from './fold';

/** What of a note is read. */
export interface Readable {
	title: string;
	body: string;
	/** The day a daily note is of, which names it while it has no title. */
	day?: string | null;
	aliases: string[];
	tags: string[];
	fields: { name: string; kind: string; value: string }[];
}

/** A note as it is looked through. Paragraphs, and each of the others, are lines of their own. */
export interface Folded {
	/** Its name and other names, each between two line breaks. */
	names: string;
	/** Tags and fields. */
	about: string;
	text: string;
}

/**
 * The lines of a text that say something, as they read: the letter for a code such
 * as &#97;, and none of what only the app reads.
 */
export function textLines(body: string): string[] {
	const out: string[] = [];
	eachLine(body, { code: true, whole: true }, (words) => {
		const line = squeeze(words);
		if (line) out.push(line);
	});
	return out;
}

/** What a field says, in lines. The one that is a note or a picture holds only its ID. */
export function fieldLines(field: Readable['fields'][number]): string[] {
	const value = field.kind === 'link' || field.kind === 'picture' ? '' : field.value;
	const [first = '', ...more] = value.split(/\r\n|\r|\n/).map(squeeze);
	return [squeeze(`${field.name}: ${first}`), ...more].filter(Boolean);
}

export const readText = (body: string): string => fold(textLines(body).join('\n'));

export const readNames = (note: Pick<Readable, 'title' | 'body' | 'aliases' | 'day'>): string =>
	fold(`\n${[noteName(titled(note, true), note.body), ...note.aliases.map(squeeze)].join('\n')}\n`);

export const readAbout = (note: Pick<Readable, 'tags' | 'fields'>): string =>
	fold([...note.tags.map((t) => `#${t}`), ...note.fields.flatMap(fieldLines)].join('\n'));
