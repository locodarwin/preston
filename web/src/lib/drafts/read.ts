// What is in a draft: from this device when it was made or opened here
// before, else from the server.
import { api, ApiError, call } from '../api/client';
import { local } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import { textsHere } from './keep';
import type { BookNames, BookText, DraftSection } from './types';

/** The most texts the server gives by name at a time. */
const MOST_ASKED = 100;

/** The project a draft is of and the names it has, wherever it is known. */
async function about(ws: string, id: string): Promise<{ project: string; names: BookNames }> {
	const here = await local.drafts.get(id);
	if (here) return { project: here.project, names: here.book };
	const row = engine
		.replica(ws)
		?.drafts()
		.find((d) => d.id === id);
	if (!row) throw new ApiError('not_found', 'This draft is gone.', 404);
	return { project: row.projectId, names: row.book };
}

/** What was in the book in a draft, in reading order, without the texts. */
export async function draftSections(ws: string, draftId: string): Promise<DraftSection[]> {
	return (await listOf(ws, draftId)).filter((s) => !s.trashed);
}

/** All that is in a draft, with what was in the trash. */
async function listOf(ws: string, draftId: string): Promise<DraftSection[]> {
	const had = await local.draftLists.get(draftId);
	if (had) return had.sections;
	const { project } = await about(ws, draftId);
	const list = await call(
		api.GET('/libraries/{libraryId}/drafts/{draftId}/sections', {
			params: { path: { libraryId: ws, draftId } }
		})
	);
	const sections = list.map((s): DraftSection => ({
		id: s.id,
		parentId: s.parent_id ?? null,
		kind: s.kind as DraftSection['kind'],
		role: s.role as DraftSection['role'],
		title: s.title,
		synopsis: s.synopsis,
		numbered: s.numbered,
		included: s.included,
		sortKey: s.sort_key,
		words: s.words,
		hash: s.hash,
		...(s.trashed ? { trashed: true } : {})
	}));
	await kept(() => local.draftLists.put({ id: draftId, ws, project, sections }));
	return sections;
}

/** Keeping it is for the next time: a device without room shows it all the same. */
async function kept(write: () => Promise<unknown>) {
	try {
		await write();
	} catch (err) {
		console.warn('Preston: a draft could not be kept on this device:', err);
	}
}

/** A whole draft, to read or compare. */
export async function loadDraft(ws: string, draftId: string): Promise<BookText> {
	const { project, names } = await about(ws, draftId);
	const sections = await listOf(ws, draftId);
	const hashes = [...new Set(sections.map((s) => s.hash))];
	const texts = await textsHere(project, hashes);
	const missing = hashes.filter((h) => !texts.has(h));
	if (missing.length) {
		const got = await call(
			api.GET('/libraries/{libraryId}/drafts/{draftId}/texts', {
				params: {
					path: { libraryId: ws, draftId },
					// Nearly all of it: all at once.
					query: missing.length <= MOST_ASKED ? { hash: missing } : {}
				}
			})
		);
		for (const t of got) texts.set(t.hash, t.text);
		if (missing.some((h) => !texts.has(h)))
			throw new ApiError('incomplete', 'Some of this draft could not be loaded. Try again.', 500);
		await kept(() =>
			local.draftTexts.bulkPut(
				missing.map((hash) => ({ ws, project, hash, text: texts.get(hash)! }))
			)
		);
	}
	const of = new Map(sections.map((s) => [s.id, s.hash]));
	return {
		draftId,
		names,
		sections: sections.filter((s) => !s.trashed),
		trashed: sections.filter((s) => s.trashed),
		textOf: (id) => texts.get(of.get(id) ?? '') ?? ''
	};
}

/** The book as it is on this device now, with what is being typed. */
export async function bookNow(ws: string, projectId: string): Promise<BookText> {
	const { readBook, takeBook } = await import('./text');
	return readBook(takeBook(ws, projectId));
}
