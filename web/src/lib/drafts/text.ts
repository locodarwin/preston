// The text of a book's sections on this device, as Markdown: what a draft
// keeps, and what a draft is compared with. Taken at one moment, and read out
// of the live documents a few at a time after it, so that a long book does
// not hold the page up.
import type { JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import { treeOf, type SectionNode } from '../book/tree';
import { countWords, wordsOf } from '../book/words';
import { readMarkdown } from '../components/exchange/markdownBody';
import { textOfRows } from '../components/exchange/projectBook';
import { docExtensions } from '../docs/extensions';
import { sha256 } from '../hashid';
import { engine } from '../sync/engine.svelte';
import type { Section } from '../sync/entities';
import { saveTyping } from '../sync/openBooks.svelte';
import type { Row } from '../sync/replica.svelte';
import type { BookNames, BookText, DraftSection } from './types';

/** How long the page waits at most, in milliseconds. */
const SLICE = 12;

/** Gives the page a turn whenever work has gone on for a while. */
export function breather(): () => Promise<void> {
	let until = performance.now() + SLICE;
	return async () => {
		if (performance.now() < until) return;
		await new Promise((r) => setTimeout(r));
		until = performance.now() + SLICE;
	};
}

/** Names a text by what it says, as the server does. */
export const hashOf = (text: string): string =>
	Array.from(sha256(new TextEncoder().encode(text)), (x) => x.toString(16).padStart(2, '0')).join(
		''
	);

let writer: MarkdownManager | undefined;
const markdownOf = (json: JSONContent): string => {
	writer ??= new MarkdownManager({ extensions: docExtensions() });
	// The server leaves a NUL out of a text, and takes none that has one.
	return writer.serialize(json).replaceAll('\0', '').replace(/\n+$/, '');
};

/**
 * A section's text. The server writes a document down in its own way and may
 * be behind what is here: where it is not, its text is taken as it is, so that
 * a scene nobody touched has one text everywhere.
 */
function textOf(section: Section, rows: Row[]): string {
	const json = textOfRows(rows);
	if (!json) return section.body;
	const mine = markdownOf(json);
	const { body } = section;
	if (mine === body || !body) return mine;
	try {
		if (markdownOf(readMarkdown(body)) === mine) return body;
	} catch {
		// What cannot be read is no reason to take it.
	}
	return mine;
}

interface Read {
	rows: Row[];
	body: string;
	text: string;
	hash: string;
	words: number;
}
// What each section said when it was last read. Rows never change once made,
// so the same ones say the same.
const read = new Map<string, Read>();
const KEEP = 2000;

function readSection(section: Section, rows: Row[]): Read {
	const had = read.get(section.id);
	if (
		had?.body === section.body &&
		had.rows.length === rows.length &&
		had.rows.every((r, i) => r === rows[i])
	)
		return had;
	const text = textOf(section, rows);
	const now = { rows, body: section.body, text, hash: hashOf(text), words: countWords(text) };
	if (read.size >= KEEP) read.clear();
	read.set(section.id, now);
	return now;
}

/** A book as it is at the moment this is called, to be read afterward. */
export interface Moment {
	names: BookNames;
	sections: { section: Section; parentId: string | null; rows: Row[] }[];
}

/** Takes a book as it is now, with what is being typed. All of it happens before this returns. */
export function takeBook(ws: string, projectId: string): Moment {
	saveTyping();
	const replica = engine.replica(ws);
	const project = replica?.project(projectId);
	if (!replica || !project) throw new Error('This project is not on this device.');
	const sections: Moment['sections'] = [];
	const walk = (nodes: SectionNode<Section>[], parentId: string | null) => {
		for (const { section, children } of nodes) {
			sections.push({ section, parentId, rows: replica.sectionUpdates(section.id) });
			walk(children, section.id);
		}
	};
	walk(treeOf(replica.sections(projectId)), null);
	const { name: title, subtitle, authorName: author } = project;
	return { names: { title, subtitle, author }, sections };
}

/** Reads the texts of a book that was taken. */
export async function readBook(moment: Moment): Promise<BookText & { words: number }> {
	const texts = new Map<string, string>();
	const sections: DraftSection[] = [];
	const counted: Parameters<typeof wordsOf>[0] = [];
	const breathe = breather();
	for (const { section: s, parentId, rows } of moment.sections) {
		await breathe();
		const { text, hash, words } = readSection(s, rows);
		texts.set(s.id, text);
		counted.push({ ...s, parentId, body: text });
		sections.push({
			id: s.id,
			parentId,
			kind: s.kind,
			role: s.role,
			title: s.title,
			synopsis: s.synopsis,
			numbered: s.numbered,
			included: s.included,
			sortKey: s.sortKey,
			words,
			hash
		});
	}
	return {
		draftId: null,
		names: moment.names,
		sections,
		trashed: [],
		textOf: (id) => texts.get(id) ?? '',
		words: wordsOf(counted)
	};
}
