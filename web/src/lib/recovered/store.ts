// Recovered text: what someone wrote on this device that the server refused,
// or that lost its place when two devices' edits met. The note is the same
// everywhere, without it, but the words are kept here until the person
// deletes them. They have a database of their
// own, which signing out and in leaves alone, and each is shown only to
// whoever wrote it.
import Dexie, { type Table } from 'dexie';

export type RecoveredKind =
	'subnotebook' | 'note' | 'comment' | 'drawing' | 'template' | 'word' | 'search' | 'file';

/** Some text, and what it was: "Title", "Description", "Text". */
export interface Part {
	label: string;
	text: string;
}

/** A drawing's picture, or a file that was not uploaded yet. */
export interface RecoveredFile {
	name: string;
	mime: string;
	bytes: Blob | ArrayBuffer | string;
}

export interface Recovered {
	n?: number;
	/** Whose it is. */
	user: string;
	ws: string;
	/** What it was written in: `note:<id>`. */
	key: string;
	kind: RecoveredKind;
	/** What that was called, and where it was: "Paint colors", in "House". */
	name: string;
	where: string;
	/** When it was written, by this device's clock. */
	at: string;
	/** Why it is here: the server's words, when it refused it. */
	why: string;
	parts: Part[];
	file?: RecoveredFile;
	/** The edits it came from, so one refused twice is kept once. */
	ops: string[];
	/** Typing in a live document as it was made (base64), oldest first. */
	updates: string[];
	/** Not read into parts, or joined to what was kept before, yet (read.ts). */
	fresh?: boolean;
	/** Until it is read: the rest of its document, as this device had it. */
	rows?: string[];
}

class RecoveredDB extends Dexie {
	texts!: Table<Recovered, number>;
	constructor() {
		super('preston-recovered');
		this.version(1).stores({ texts: '++n, user' });
	}
}

export const recoveredDB = new RecoveredDB();

/** A person's recovered text, newest first. */
export async function recoveredFor(user: string): Promise<Recovered[]> {
	const all = await recoveredDB.texts.where('user').equals(user).toArray();
	return all.sort((a, b) => b.at.localeCompare(a.at) || b.n! - a.n!);
}

/** Everything in one, as the text that is copied and saved. */
export function textOf(r: Pick<Recovered, 'parts'>): string {
	if (r.parts.length === 1) return r.parts[0].text;
	return r.parts.map((p) => `${p.label}:\n${p.text}`).join('\n\n');
}
