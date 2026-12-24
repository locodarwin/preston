// Another app's export, put together as a folder of texts and files, so that all of them are
// read the same way (markdown.ts). What the app says of a note beside its text goes along.
import type { SourceFile } from './archive';
import { cleanText, Notices } from './common';
import type { About, ImportedDrawing } from './details';

export type Known = About & { attached?: string[] };

/** What was picked, as it is to be read. */
export interface Source {
	/** What it is called: a folder's or a file's name, or the app's. */
	name: string;
	files: SourceFile[];
	about?: Map<string, Known>;
	/** The folders at the top are subnotebooks. */
	places?: boolean;
	/** Files that were picked one by one, in no folder: their notes go in none either. */
	single?: boolean;
	/** Names are as they are to be read. */
	named?: boolean;
	/** Which files are what a folder itself says, beside the usual ones. */
	index?: RegExp;
	notices?: Notices;
	drawings?: ImportedDrawing[];
}

const enc = new TextEncoder();

export class Folder {
	readonly files: SourceFile[] = [];
	readonly about = new Map<string, Known>();
	readonly notices = new Notices();
	#taken = new Set<string>();
	/** How many were called this so far, so that a thousand of one name take no longer. */
	#called = new Map<string, number>();

	/** A path no other file has, whatever a note is called. */
	free(dir: string, name: string, end: string): string {
		const plain =
			cleanText(name)
				.replace(/[\\/:*?"<>|#%[\]^\s]+/g, ' ')
				.trim()
				.replace(/^\.+|\.+$/g, '')
				.slice(0, 100) || 'Untitled';
		const wanted = `${dir}${dir && '/'}${plain}`;
		const key = wanted.toLowerCase();
		for (let n = (this.#called.get(key) ?? 0) + 1; ; n++) {
			const path = n > 1 ? `${wanted} ${n}` : wanted;
			// A folder with a note's name is of the notes under it.
			if (this.#taken.has(path.toLowerCase())) continue;
			this.#taken.add(path.toLowerCase());
			this.#called.set(key, n);
			return path + end;
		}
	}

	add(path: string, content: string | Uint8Array | SourceFile['read'], size = 0): string {
		const bytes = typeof content === 'string' ? enc.encode(content) : content;
		this.files.push(
			typeof bytes === 'function'
				? { path, size, read: bytes }
				: { path, size: bytes.length, read: async () => bytes }
		);
		return path;
	}
}

/** The address of one path of a folder in a text at another. */
export const addressOf = (path: string) => `/${path.split('/').map(encodeURIComponent).join('/')}`;

export const escapeHtml = (s: string) =>
	s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\0/g, '');
