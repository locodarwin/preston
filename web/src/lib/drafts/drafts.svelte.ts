// The drafts of a book, and making, naming and deleting one. Those the server
// has are rows like any other. One made here is on this device alone until it
// has gone (send.ts), and stands in the same list meanwhile.
import { liveQuery } from 'dexie';
import { ApiError } from '../api/client';
import { onSignOut } from '../forgetting';
import { local, type WaitingDraft } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import { uuid } from '../uuid';
import { keepDraft, prune } from './keep';
import type { Draft } from './types';

const now = () => new Date().toISOString();

const MOST_NAME = 200;
const MOST_NOTE = 10_000;

// Those not sent yet, as the database has them.
let waiting = $state.raw<WaitingDraft[]>([]);
let asked = 0;
let shown = 0;
/** Once over, the list has what was kept before it was asked for. */
async function readWaiting(): Promise<void> {
	const mine = ++asked;
	const all = await local.drafts.toArray();
	// Not if one asked for later was quicker.
	if (mine > shown) [shown, waiting] = [mine, all];
}

let watching = false;
/** Follows the database from the first time a list is asked for: another tab, or the sending, changes it too. */
function watch() {
	if (watching) return;
	watching = true;
	const again = () => {
		// The database was closed, as a sign-out does: the next one to ask begins anew.
		watching = false;
	};
	liveQuery(() => local.drafts.toArray()).subscribe({
		next: () => void readWaiting().catch(again),
		error: again
	});
}
onSignOut(() => {
	shown = ++asked;
	waiting = [];
	watching = false;
});

const asDraft = (d: WaitingDraft): Draft => ({
	id: d.id,
	projectId: d.project,
	name: d.name,
	note: d.note,
	createdBy: d.createdBy,
	madeAt: d.madeAt,
	words: d.words,
	sections: d.sections,
	book: d.book,
	automatic: false,
	deletedAt: d.deletedAt,
	state: d.problem ? 'refused' : d.sent ? 'saved' : 'waiting',
	problem: d.problem ?? '',
	oldServer: !!d.oldServer
});

/** What was changed about a draft since it was sent. */
export function changedHere(d: WaitingDraft): Partial<Pick<Draft, 'name' | 'note' | 'deletedAt'>> {
	const changed = (what: 'name' | 'note' | 'deletedAt') => !!d.changed?.includes(what);
	return {
		...((d.name !== d.tried?.name || changed('name')) && { name: d.name }),
		...((d.note !== d.tried?.note || changed('note')) && { note: d.note }),
		...((d.deletedAt || changed('deletedAt')) && { deletedAt: d.deletedAt })
	};
}

/** Every draft of a library, those in the trash too, newest first. */
function all(ws: string): Draft[] {
	watch();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- used up here
	const mine = new Map(waiting.filter((d) => d.ws === ws).map((d) => [d.id, d]));
	const saved = (engine.replica(ws)?.drafts() ?? []).map((row) => {
		const d = mine.get(row.id);
		mine.delete(row.id);
		// What was changed here while it was on its way is not in its row yet.
		return d ? { ...row, ...changedHere(d) } : row;
	});
	const here = [...mine.values()].map(asDraft);
	return [...saved, ...here].sort(
		(a, b) => Date.parse(b.madeAt) - Date.parse(a.madeAt) || (a.id < b.id ? 1 : -1)
	);
}

export function draftsOf(ws: string, projectId: string): Draft[] {
	return all(ws).filter((d) => d.projectId === projectId && !d.deletedAt);
}

export function draftsInTrash(ws: string, projectId?: string): Draft[] {
	return all(ws).filter((d) => d.deletedAt && (!projectId || d.projectId === projectId));
}

export function draftById(ws: string, draftId: string): Draft | undefined {
	return all(ws).find((d) => d.id === draftId);
}

/** "Draft 3": one past the highest there has been, those in the trash too. */
export function nextDraftName(ws: string, projectId: string): string {
	let highest = 0;
	for (const d of all(ws)) {
		const n = d.projectId === projectId && /^draft (\d{1,6})$/i.exec(d.name.trim());
		if (n) highest = Math.max(highest, Number(n[1]));
	}
	return `Draft ${highest + 1}`;
}

function nameFrom(name: string): string {
	const tidy = name.replace(/[\0\r\n]+/g, ' ').trim();
	if (!tidy) throw new Error('Give the draft a name.');
	if ([...tidy].length > MOST_NAME)
		throw new Error(`A draft's name can have ${MOST_NAME} characters at most.`);
	return tidy;
}
function noteFrom(note: string): string {
	const tidy = note.replaceAll('\0', '');
	if ([...tidy].length > MOST_NOTE)
		throw new Error(
			`A draft's note can have ${MOST_NOTE.toLocaleString('en-US')} characters at most.`
		);
	return tidy;
}

/**
 * Freezes a book as it is on this device at this moment, what is being typed
 * with it, and settles once the draft is kept here. It goes to the server when
 * the edits before it have.
 */
export async function freezeBook(
	ws: string,
	projectId: string,
	as: { name: string; note?: string }
): Promise<string> {
	const name = nameFrom(as.name);
	const note = noteFrom(as.note ?? '');
	// The editor's code comes first: from here to where the book is taken
	// nothing is waited for, so it is taken as it is when that is done.
	const { readBook, takeBook } = await import('./text');
	const taken = takeBook(ws, projectId);
	const madeAt = now();
	if (!taken.sections.length) throw new Error('There is nothing in this project yet.');
	const unsent = (await engine.unsent()).filter((p) => p.ws === ws);
	const book = await readBook(taken);
	const id = uuid();
	try {
		await keepDraft(
			{
				id,
				ws,
				project: projectId,
				name,
				note,
				madeAt,
				createdBy: engine.user ?? '',
				words: book.words,
				sections: book.sections.length,
				book: book.names,
				after: unsent.at(-1)?.n ?? 0,
				deletedAt: null
			},
			book.sections,
			book.textOf
		);
	} catch (err) {
		console.warn('Preston: a draft could not be kept:', err);
		throw new Error('This device has no room to keep the draft.', { cause: err });
	}
	await readWaiting();
	void engine.flush();
	return id;
}

/**
 * Changes a draft: where it waits to be sent, and its row once that has come.
 * For a moment there are both, and what waits has the last word (send.ts).
 */
async function change(
	ws: string,
	id: string,
	here: Partial<Pick<WaitingDraft, 'name' | 'note' | 'deletedAt'>>,
	row: Record<string, unknown>
): Promise<void> {
	const waits = await local.drafts
		.where('id')
		.equals(id)
		.modify((d) => {
			const what = Object.keys(here) as NonNullable<WaitingDraft['changed']>;
			Object.assign(d, here, { changed: [...new Set([...(d.changed ?? []), ...what])] });
		});
	if (waits) await readWaiting();
	if (engine.replica(ws)?.get('draft', id)) await engine.mutate(ws, 'draft', id, row);
	else if (!waits) throw new ApiError('not_found', 'This draft is gone.', 404);
}

export async function renameDraft(ws: string, draftId: string, name: string): Promise<void> {
	const tidy = nameFrom(name);
	await change(ws, draftId, { name: tidy }, { name: tidy });
}

export async function setDraftNote(ws: string, draftId: string, note: string): Promise<void> {
	const tidy = noteFrom(note);
	await change(ws, draftId, { note: tidy }, { note: tidy });
}

export async function deleteDraft(ws: string, draftId: string): Promise<void> {
	const at = now();
	await change(ws, draftId, { deletedAt: at }, { deleted_at: at });
}

export async function bringBackDraft(ws: string, draftId: string): Promise<void> {
	await change(ws, draftId, { deletedAt: null }, { deleted_at: null });
}

/** Sends a refused draft again. */
export async function retryDraft(_ws: string, draftId: string): Promise<void> {
	await local.drafts
		.where('id')
		.equals(draftId)
		.modify((d) => void delete d.problem);
	await readWaiting();
	await engine.flush();
}

/** Throws a draft away that the server does not have. */
export async function discardDraft(ws: string, draftId: string): Promise<void> {
	const d = await local.drafts.get(draftId);
	if (!d) return;
	if (d.sent) return deleteDraft(ws, draftId);
	await local.drafts.delete(draftId);
	await prune(ws);
	await readWaiting();
}
