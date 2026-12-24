// An export from the server (server/internal/syncer/exchange.go), read back for the kinds of
// file that are made of it here: web pages, print and Word. Everything is in it, so a notebook
// that this device doesn't hold can be exported too.
import type { JSONContent } from '@tiptap/core';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { resolvePath } from '../import/archive';
import { safeHref } from '../import/common';
import { inflate, readZip, ZipError, type Entry } from '../import/zip';
import { ExportError } from './job';

export interface ExportedNote {
	id: string;
	/** Where its Markdown is: House/Roof.md. */
	path: string;
	title: string;
	/** How many notes it is under. */
	depth: number;
	/** The subnotebook it is in, or '' for none. */
	place: string;
	tags: string[];
	aliases: string[];
	fields: { name: string; value: string }[];
	/** The files on it, where they are and what they were called. */
	files: { path: string; name: string }[];
}

/** Where an address in a note leads: another note, a file, or out of the export. */
export type Target = { note: ExportedNote } | { file: string } | { href: string } | null;

interface Row {
	id: string;
	path?: string;
	doc?: string;
	fields: Record<string, unknown>;
}
interface Head {
	name: string;
	rows: Partial<Record<string, Row[]>>;
}

const MOST = 200 << 20;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string') : []);
/** Keys sort by their characters, as the server and the app do. */
const byKey = (a: Row, b: Row) => {
	const [x, y] = [str(a.fields.sort_key), str(b.fields.sort_key)];
	return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : 1;
};

export class Exported {
	readonly name: string;
	/** In the order a person would read them: each with those under it after it. */
	readonly notes: ExportedNote[] = [];
	#byId = new Map<string, ExportedNote>();
	#byPath = new Map<string, ExportedNote>();
	#docs = new Map<string, string>();
	/** Paths of files, by the IDs addresses have. */
	#files = new Map<string, string>();

	constructor(
		private zip: Uint8Array,
		private entries: Map<string, Entry>,
		head: Head
	) {
		this.name = head.name;
		const rows = (name: string) => head.rows[name] ?? [];
		for (const r of [...rows('note_attachment'), ...rows('file_version')])
			if (r.path) this.#files.set(r.id, r.path);
		const places = [...rows('subnotebook')].sort(byKey);
		const order = new Map(places.map((p, i) => [p.id, i]));
		const under = new Map<string, Row[]>();
		const all = new Map(rows('note').map((r) => [r.id, r]));
		for (const r of all.values()) {
			const parent = str(r.fields.parent_id);
			const key = all.has(parent) ? parent : '';
			under.set(key, [...(under.get(key) ?? []), r]);
		}
		const on = (name: string) => {
			const out = new Map<string, Row[]>();
			for (const r of [...rows(name)].sort(byKey)) {
				const note = str(r.fields.note_id);
				out.set(note, [...(out.get(note) ?? []), r]);
			}
			return out;
		};
		const fields = on('note_field');
		const files = on('note_attachment');
		const titles = new Map(rows('note').map((r) => [r.id, str(r.fields.title)]));
		const walk = (parent: string, depth: number) => {
			const list_ = (under.get(parent) ?? []).sort(byKey);
			if (!parent) {
				const at = (r: Row) => order.get(str(r.fields.subnotebook_id)) ?? places.length;
				list_.sort((a, b) => at(a) - at(b));
			}
			for (const r of list_) {
				const note: ExportedNote = {
					id: r.id,
					path: r.path ?? '',
					title: str(r.fields.title) || (r.path ?? '').replace(/^.*\/|\.md$/g, '') || 'Untitled',
					depth,
					place: str(places[order.get(str(r.fields.subnotebook_id)) ?? -1]?.fields.name),
					tags: list(r.fields.tags),
					aliases: list(r.fields.aliases),
					fields: (fields.get(r.id) ?? []).flatMap((f) => {
						const value = str(f.fields.value);
						const shown = titles.get(value) ?? value;
						return shown ? [{ name: str(f.fields.name), value: shown }] : [];
					}),
					files: (files.get(r.id) ?? []).flatMap((f) =>
						f.path ? [{ path: f.path, name: str(f.fields.filename) }] : []
					)
				};
				this.notes.push(note);
				this.#byId.set(note.id, note);
				if (note.path) this.#byPath.set(note.path, note);
				if (r.doc) this.#docs.set(note.id, r.doc);
				walk(r.id, depth + 1);
			}
		};
		walk('', 0);
	}

	has(path: string): boolean {
		return this.entries.has(path);
	}

	/** The files beside the notes: pictures, documents. */
	otherFiles(): string[] {
		return [...this.entries.keys()].filter(
			(p) =>
				!p.endsWith('/') &&
				!p.startsWith('preston/') &&
				p !== 'preston.json' &&
				p !== 'README.txt' &&
				!this.#byPath.has(p)
		);
	}

	async bytes(path: string): Promise<Uint8Array | null> {
		const e = this.entries.get(path);
		return e ? inflate(this.zip, e, MOST) : null;
	}

	/** What a note says. One nobody has opened since it was made has only its Markdown. */
	async text(
		note: ExportedNote,
		readMarkdown: (md: string) => Promise<JSONContent>
	): Promise<JSONContent> {
		const at = this.#docs.get(note.id);
		const live = at ? await this.bytes(at) : null;
		if (live) {
			const doc = new Y.Doc();
			try {
				Y.applyUpdate(doc, live);
				return yXmlFragmentToProsemirrorJSON(doc.getXmlFragment('default')) as JSONContent;
			} finally {
				doc.destroy();
			}
		}
		const md = new TextDecoder().decode((await this.bytes(note.path)) ?? new Uint8Array());
		return readMarkdown(md.replace(/^---\n[\s\S]*?\n---\n\n?/, ''));
	}

	/** Where an address in a note leads. */
	target(from: ExportedNote, address: string): Target {
		const id = /^\/[^?#]*\?(?:[^#]*&)?note=([0-9a-f-]{36})/i.exec(address);
		if (id) {
			const note = this.#byId.get(id[1].toLowerCase());
			return note ? { note } : null;
		}
		const file = /^\/api\/v1\/notebooks\/[^/]+\/(?:attachments|file-versions)\/([^/]+)\/file/.exec(
			address
		);
		if (file) {
			const path = this.#files.get(file[1]);
			return path ? { file: path } : null;
		}
		const href = safeHref(address);
		if (href) return { href };
		if (/^(?:[a-z][\w+.-]*:|[/#])/i.test(address)) return null;
		let path: string | null;
		try {
			path = resolvePath(from.path, decodeURIComponent(address.replace(/[?#].*$/, '')));
		} catch {
			return null;
		}
		if (path === null) return null;
		const note = this.#byPath.get(path);
		return note ? { note } : this.has(path) ? { file: path } : null;
	}
}

export async function readExport(zip: Uint8Array): Promise<Exported> {
	try {
		const entries = readZip(zip);
		const head = entries.get('preston.json');
		if (!head) throw new ZipError('unreadable');
		const json = new TextDecoder().decode(await inflate(zip, head, MOST));
		return new Exported(zip, entries, JSON.parse(json));
	} catch (err) {
		if (err instanceof ZipError || err instanceof SyntaxError)
			throw new ExportError(
				err instanceof ZipError && err.reason === 'large'
					? 'This is too much for one file of this kind. Export it as Markdown.'
					: 'The export did not arrive whole. Try again.'
			);
		throw err;
	}
}
