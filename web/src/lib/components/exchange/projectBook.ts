// A project on this device as a Book, which exports read: its details, its
// sections as a tree, and each section's text out of its live document. Text
// is read a section at a time, giving the page a turn in between, so a long
// book does not hold it up. It needs no connection.
import type { JSONContent } from '@tiptap/core';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { treeOf, type SectionNode } from '../../book/tree';
import type { Book, BookSection } from '../../book/types';
import { ImportError, Pace, type ImportOptions } from '../../import/common';
import { docRows, putIn } from '../../sync/docRows';
import { engine } from '../../sync/engine.svelte';
import type { Section } from '../../sync/entities';
import { readPicture, versionOf } from '../../sync/book/pictures';
import { FRAGMENT } from '../../sync/liveBody';
import { saveTyping } from '../../sync/openBooks.svelte';
import type { Replica, Row } from '../../sync/replica.svelte';

const EMPTY: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

/** A document's text, from its rows. Null when there is none to read in them. */
export function textOfRows(rows: Pick<Row, 'id' | 'values'>[]): JSONContent | null {
	const doc = new Y.Doc();
	try {
		if (!putIn(doc, docRows(rows), null)) return null;
		const json = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(FRAGMENT)) as JSONContent;
		return json.content?.length ? json : EMPTY;
	} finally {
		doc.destroy();
	}
}

/** Text written through the API, which has no document on this device yet. */
async function fromMarkdown(body: string): Promise<JSONContent> {
	const { readMarkdown } = await import('./markdownBody');
	return readMarkdown(body);
}

export async function textOf(replica: Replica, section: Section): Promise<JSONContent> {
	const found = textOfRows(replica.sectionUpdates(section.id));
	if (found) return found;
	return section.body.trim() ? fromMarkdown(section.body) : EMPTY;
}

/** The project as a book. Throws the signal's reason when it was stopped. */
export async function bookOfProject(
	ws: string,
	projectId: string,
	options: ImportOptions = {}
): Promise<Book> {
	// The last words typed may not be in the rows yet.
	saveTyping();
	const replica = engine.replica(ws);
	const project = replica?.anyProject(projectId);
	if (!replica || !project) throw new ImportError('This project is not on this device.');
	const all = replica.sections(projectId);
	const pace = new Pace(options);
	let done = 0;
	const read = async (nodes: SectionNode<Section>[]): Promise<BookSection[]> => {
		const out: BookSection[] = [];
		for (const { section, children } of nodes) {
			await pace.step(done++ / all.length);
			const { id, kind, role, title, numbered, included } = section;
			out.push({
				id,
				kind,
				role,
				title,
				numbered,
				included,
				// What is left out of the book is not read at all.
				body: included ? await textOf(replica, section) : EMPTY,
				children: included ? await read(children) : []
			});
		}
		return out;
	};
	const sections = await read(treeOf(all));
	pace.done();
	const series = replica.series(project.seriesId);
	return {
		id: project.id,
		title: project.name,
		subtitle: project.subtitle,
		author: project.authorName,
		language: project.language || 'en-US',
		description: project.description,
		series: series ? { name: series.name, number: project.seriesNumber } : null,
		// Projects have a color and no picture yet.
		cover: null,
		sections,
		// Only the library's own: an address in the text can name any other.
		image: async (src) => (versionOf(src)?.ws === ws ? readPicture(src) : null)
	};
}
