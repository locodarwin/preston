// Putting back what a draft has. One scene is an edit like any other, made
// here and undone here. The whole book is the server's to do, in one go
// (syncer/draftrestore.go), with the book as it was kept as a draft first.
import { api, ApiError, call } from '../api/client';
import { createSection, replicaOf, restoreSection, setDeleted } from '../sync/data';
import { mayHold } from '../book/tree';
import { local } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import { saveTyping } from '../sync/openBooks.svelte';
import { uuid } from '../uuid';
import { loadDraft } from './read';
import type { BookText, DraftSection } from './types';

export interface SceneRestored {
	/** Where the text is now: the same section, or a new one when it was gone for good. */
	sectionId: string;
	how: 'edited' | 'brought back' | 'made again' | 'same';
	undo: () => Promise<boolean>;
}

/** How long what is in the trash is counted on: a day less than the server keeps it. */
const IN_TRASH = 29 * 24 * 60 * 60 * 1000;

/** Puts one section back as a draft has it. */
export async function restoreScene(
	ws: string,
	draftId: string,
	sectionId: string
): Promise<SceneRestored> {
	const draft = await loadDraft(ws, draftId);
	const kept = [...draft.sections, ...draft.trashed].find((s) => s.id === sectionId);
	if (!kept) throw new ApiError('not_found', 'This draft does not have that section.', 404);
	const text = draft.textOf(sectionId);
	const { putText } = await import('./edit');
	saveTyping();
	const now = replicaOf(ws).section(sectionId);
	if (now && !now.deletedAt) {
		const undo = await putText(ws, sectionId, text);
		return { sectionId, how: undo ? 'edited' : 'same', undo: undo ?? (async () => false) };
	}
	if (now?.deletedAt && Date.now() - Date.parse(now.deletedAt) < IN_TRASH) {
		const back = engine.track(() => restoreSection(ws, sectionId));
		await back.done;
		const undoText = await putText(ws, sectionId, text);
		return {
			sectionId,
			how: 'brought back',
			undo: async () => {
				await undoText?.();
				return back.undo();
			}
		};
	}
	const made = await makeAgain(ws, draft, kept);
	await putText(ws, made, text);
	return {
		sectionId: made,
		how: 'made again',
		undo: async () => {
			const section = replicaOf(ws).section(made);
			if (!section || section.deletedAt) return false;
			await setDeleted(ws, 'section', [section], new Date().toISOString());
			return true;
		}
	};
}

/**
 * Makes a section anew where it was: in what held it, or the nearest thing
 * above that which is still there, after whatever came before it there.
 */
async function makeAgain(ws: string, draft: BookText, kept: DraftSection): Promise<string> {
	const replica = replicaOf(ws);
	const projectId = replica.drafts().find((d) => d.id === draft.draftId)?.projectId;
	const project = projectId ?? (await local.drafts.get(draft.draftId!))?.project;
	if (!project) throw new ApiError('not_found', 'This draft is gone.', 404);
	const live = new Map(replica.sections(project).map((s) => [s.id, s]));
	const inDraft = new Map(draft.sections.map((s) => [s.id, s]));
	// The way up, itself first: what is just under the parent it gets is what
	// it takes its place from.
	let child = kept;
	let up = kept.parentId ? inDraft.get(kept.parentId) : undefined;
	while (up && !(live.has(up.id) && mayHold(live.get(up.id)!.kind, kept.kind))) {
		child = up;
		up = up.parentId ? inDraft.get(up.parentId) : undefined;
	}
	const parentId = up?.id ?? null;
	const here = [...live.values()].filter(
		(s) => (s.parentId && live.has(s.parentId) ? s.parentId : null) === parentId
	);
	const beside = draft.sections.filter((s) => s.parentId === child.parentId);
	const before = beside.slice(0, beside.indexOf(child)).reverse();
	const after = beside.slice(beside.indexOf(child) + 1);
	const index = (s: DraftSection) => here.findIndex((h) => h.id === s.id);
	const last = before.map(index).find((i) => i >= 0);
	const next = after.map(index).find((i) => i >= 0);
	const at = last !== undefined ? last + 1 : (next ?? here.length);
	const keys = [here[at - 1]?.sortKey ?? null, here[at]?.sortKey ?? null];
	const [lower, upper] = keys;
	const { kind, role, title, synopsis, numbered, included } = kept;
	return createSection(
		ws,
		project,
		{ kind, role, title, synopsis, numbered, included },
		{
			parentId,
			before: lower,
			// Two devices can give two sections one key.
			after: lower !== null && upper !== null && lower >= upper ? null : upper
		}
	);
}

// The IDs of restores whose answer was lost, by draft: sent again under the
// same one, a restore that was done is not done twice. Each is with how the
// book was when it was asked for, and counts for that book only: once its text
// has changed, by the restore or by anyone, restoring it is a new thing to do.
const lost = new Map<string, { id: string; book: string }>();

/** Says how a book is on this device: another text, place or detail of it gives another answer. */
function stateOf(ws: string, projectId: string): string {
	const replica = replicaOf(ws);
	return JSON.stringify(
		replica
			.sections(projectId)
			.map((s) => [
				s.id,
				replica.get('section', s.id)?.clocks,
				replica.sectionUpdates(s.id).map((r) => r.id)
			])
	);
}

/** Puts the whole book back as a draft has it. Answers the draft of the book as it was before. */
export async function restoreBook(ws: string, draftId: string): Promise<{ before: string }> {
	saveTyping();
	const replica = replicaOf(ws);
	const project =
		replica.drafts().find((d) => d.id === draftId)?.projectId ??
		(await local.drafts.get(draftId))?.project;
	if (!project) throw new ApiError('not_found', 'This draft is gone.', 404);
	const asked = lost.get(draftId);
	if (asked && (replica.get('draft', asked.id) || asked.book !== stateOf(ws, project)))
		lost.delete(draftId);
	// What was typed here is in the book, and so in the draft of it that is made first.
	await engine.flush();
	const unsent = async () =>
		(await engine.unsent()).some((p) => p.ws === ws) ||
		!!(await local.drafts.get(draftId).then((d) => d && !d.sent));
	if (await unsent()) {
		const { sendDrafts } = await import('./send');
		await sendDrafts();
		if (await unsent())
			throw new ApiError(
				'network',
				'Your latest changes have not been sent yet. Try again when you are online.',
				0
			);
	}
	const id = lost.get(draftId)?.id ?? uuid();
	lost.set(draftId, { id, book: stateOf(ws, project) });
	let before: string;
	try {
		// The draft it answers with may be one from before, of the very same book.
		({ id: before } = await call(
			api.POST('/libraries/{libraryId}/drafts/{draftId}/restore', {
				params: { path: { libraryId: ws, draftId } },
				body: { id }
			})
		));
	} catch (err) {
		// Refused, and so not done: the next one is another.
		if (err instanceof ApiError && err.status >= 400 && err.status < 500) lost.delete(draftId);
		throw err;
	}
	lost.delete(draftId);
	await engine.pull(ws);
	return { before };
}
