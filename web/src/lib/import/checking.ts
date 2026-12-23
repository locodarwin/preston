// What the import specs check every body with: the editor's real schema, and
// that no word of a source is missing from what was made of it. Only specs
// import this.
import { getSchema, type JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import type { BookSection, ImportedBook, ImportedPages } from '../book/types';
import { docExtensions } from '../docs/extensions';

let schema: Schema | null = null;

/** Throws when a body is not one the editor can hold, or holds what an import never makes. */
export function checkBody(body: JSONContent) {
	schema ??= getSchema(docExtensions());
	const node = schema.nodeFromJSON(body);
	node.check();
	node.descendants((n) => {
		if (n.type.name === 'viewEmbed' || n.type.name === 'reportEmbed')
			throw new Error(`An import made a ${n.type.name}.`);
		for (const m of n.marks) {
			const href = m.attrs.href;
			if (
				m.type.name === 'link' &&
				!/^(?:https?:|ftps?:|mailto:|tel:|import-page:|import:)/.test(href)
			)
				throw new Error(`An import made a link to ${href}.`);
		}
		if (n.type.name === 'image' && !String(n.attrs.src).startsWith('import:'))
			throw new Error(`An import made a picture of ${n.attrs.src}.`);
	});
}

export const sectionsOf = (list: BookSection[]): BookSection[] =>
	list.flatMap((s) => [s, ...sectionsOf(s.children)]);

export function checkBook(book: ImportedBook) {
	const all = sectionsOf(book.sections);
	if (new Set(all.map((s) => s.id)).size !== all.length)
		throw new Error('Two sections share an ID.');
	for (const s of all) {
		checkBody(s.body);
		if (s.title.length > 200) throw new Error('A title is too long.');
	}
	checkFiles(
		all.map((s) => s.body),
		book.files.map((f) => f.name)
	);
}

export function checkPages(made: ImportedPages) {
	const paths = new Set(made.pages.map((p) => p.path));
	if (paths.size !== made.pages.length) throw new Error('Two pages share a path.');
	for (const p of made.pages) {
		checkBody(p.body);
		if (p.parent !== null && !paths.has(p.parent)) throw new Error(`${p.path} has no parent.`);
		if (p.title.length > 200) throw new Error('A title is too long.');
		for (const href of hrefs(p.body)) {
			if (!href.startsWith('import-page:')) continue;
			const to = href.slice('import-page:'.length).split('#')[0];
			if (!paths.has(to) && !made.planned.includes(to)) throw new Error(`Nothing is at ${to}.`);
		}
	}
	checkFiles(
		made.pages.map((p) => p.body),
		made.files.map((f) => f.name)
	);
}

/** Every import: address leads to a file that came along, and every file is used. */
function checkFiles(bodies: JSONContent[], names: string[]) {
	const used = new Set(bodies.flatMap(hrefs).filter((h) => h.startsWith('import:')));
	for (const h of used) if (!names.includes(h.slice(7))) throw new Error(`No file for ${h}.`);
	for (const n of names) if (!used.has(`import:${n}`)) throw new Error(`Nothing uses ${n}.`);
}

export function hrefs(n: JSONContent): string[] {
	const own = [
		...(n.marks ?? []).map((m) => m.attrs?.href),
		n.type === 'image' ? n.attrs?.src : undefined
	].filter((s): s is string => typeof s === 'string');
	return [...own, ...(n.content ?? []).flatMap(hrefs)];
}

/** Every word there is anywhere in a value: its texts, addresses and names. */
export function wordsIn(value: unknown): Map<string, number> {
	const out = new Map<string, number>();
	const read = (v: unknown) => {
		if (typeof v === 'string') {
			for (const w of v
				.normalize('NFKC')
				.toLowerCase()
				.match(/[\p{L}\p{N}]+/gu) ?? [])
				out.set(w, (out.get(w) ?? 0) + 1);
		} else if (Array.isArray(v)) joined(v).forEach(read);
		else if (v && typeof v === 'object' && !(v instanceof Uint8Array))
			for (const [k, x] of Object.entries(v)) if (k !== 'type' && k !== 'id') read(x);
	};
	return (read(value), out);
}

/** Texts side by side as one, so that a word half in bold is one word. */
function joined(list: unknown[]): unknown[] {
	const out: unknown[] = [];
	let words = '';
	for (const n of list as JSONContent[]) {
		if (n?.type === 'text') {
			words += n.text;
			out.push(n.marks);
		} else {
			out.push(words, n);
			words = '';
		}
	}
	return [...out, words];
}

/** The words that are in `source` more often than in `made`. */
export function lostWords(source: unknown, made: unknown): string[] {
	const has = wordsIn(made);
	return [...wordsIn(source)].filter(([w, n]) => (has.get(w) ?? 0) < n).map(([w]) => w);
}
