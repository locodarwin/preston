// What drafts are on this device: the list and texts of each that was made or
// opened here. What is in a draft never changes, so it is asked for once, and
// is there offline from then on.
import { local, type DraftText, type WaitingDraft } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import type { DraftSection } from './types';

const { drafts, draftLists, draftTexts, draftWords } = local;

/** Keeps a draft made here, whole: until the server has it, it is nowhere else. */
export async function keepDraft(
	draft: WaitingDraft,
	sections: DraftSection[],
	textOf: (sectionId: string) => string
): Promise<void> {
	const { ws, project, id } = draft;
	const texts = new Map(sections.map((s) => [s.hash, textOf(s.id)]));
	await local.transaction('rw', drafts, draftLists, draftTexts, async () => {
		await draftTexts.bulkPut([...texts].map(([hash, text]) => ({ ws, project, hash, text })));
		await draftLists.put({ id, ws, project, sections });
		await drafts.put(draft);
	});
}

/** The texts of a project's drafts that are here, by their hashes. */
export async function textsHere(project: string, hashes: string[]): Promise<Map<string, string>> {
	const found = await draftTexts.bulkGet(hashes.map((h): [string, string] => [project, h]));
	return new Map(found.filter((t): t is DraftText => !!t).map((t) => [t.hash, t.text]));
}

/**
 * Lets go of what is kept of drafts that are gone, or that this person may
 * not see any more, and of texts no draft kept here has.
 */
export async function prune(ws: string): Promise<void> {
	const replica = engine.replica(ws);
	// Without a copy of the library there is no telling.
	if (!replica || !engine.hasCopy(ws)) return;
	await local.transaction('rw', drafts, draftLists, draftTexts, draftWords, async () => {
		const waiting = new Set(await drafts.where('ws').equals(ws).primaryKeys());
		const there = (id: string) => waiting.has(id) || !!replica.get('draft', id);
		const lists = await draftLists.where('ws').equals(ws).toArray();
		await draftLists.bulkDelete(lists.filter((l) => !there(l.id)).map((l) => l.id));
		const had = new Set(
			lists
				.filter((l) => there(l.id))
				.flatMap((l) => l.sections.map((s) => `${l.project}/${s.hash}`))
		);
		const texts = await draftTexts.where('ws').equals(ws).primaryKeys();
		await draftTexts.bulkDelete(texts.filter(([project, hash]) => !had.has(`${project}/${hash}`)));
		const pairs = await draftWords.where('ws').equals(ws).primaryKeys();
		await draftWords.bulkDelete(pairs.filter((p) => !p.split('/').every(there)));
	});
}
