// Sends the drafts made on this device: each after the edits made before it,
// its list first, then the texts the server says it lacks. The server keeps a
// draft whole or not at all, and one sent twice once, so whatever is cut off
// is simply sent again.
import { api, ApiError, call, type Schemas } from '../api/client';
import { local, type WaitingDraft } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import { changedHere } from './drafts.svelte';
import { prune, textsHere } from './keep';
import { recover, say } from './recover';
import { mayReadDrafts } from './role';

/** How much text goes at once: the server takes 8 MB, and escaping makes it larger. */
const BATCH = 3_000_000;
const MOST_TEXTS = 500;
/** How many times the server may ask for texts before the draft waits for the next go. */
const ROUNDS = 4;

/** Not now, but later: anything that says nothing about the draft itself. */
const passing = (err: unknown) =>
	!(err instanceof ApiError) ||
	err.status >= 500 ||
	[0, 401, 408, 426, 429].includes(err.status) ||
	err.code === 'other_user' ||
	/^http_/.test(err.code);

let again: ReturnType<typeof setTimeout> | undefined;
let last: Promise<unknown> = Promise.resolve();

/** Sends every draft that can go. One tab at a time does this. */
export function sendDrafts(): Promise<void> {
	const run = async () => {
		const tried = new Set<string>();
		for (;;) {
			const next = (await local.drafts.toArray()).find(
				(d) => !d.problem && !tried.has(d.id) && !(notBefore.get(d.id)! > Date.now())
			);
			if (!next || !engine.running || engine.updateRequired) return;
			tried.add(next.id);
			try {
				await sendOne(next);
			} catch (err) {
				if (!passing(err)) {
					await refused(next, (err as ApiError).message, (err as ApiError).status);
					continue;
				}
				console.warn('Preston: a draft waits to be sent:', err);
				const wait = err instanceof ApiError ? (err.retryAfter ?? 60) : 60;
				clearTimeout(again);
				again = setTimeout(() => void engine.flush(), Math.min(3600, Math.max(5, wait)) * 1000);
				return;
			}
		}
	};
	if (navigator.locks) return navigator.locks.request('preston-drafts', run);
	const next = last.then(run, run);
	last = next.catch(() => {});
	return next;
}

async function sendOne(d: WaitingDraft): Promise<void> {
	if (!d.sent) {
		// What was typed before it goes first, so that nobody sees a draft of
		// words the book does not have yet.
		const before = await local.outbox
			.where('n')
			.belowOrEqual(d.after)
			.filter((p) => p.ws === d.ws)
			.count();
		if (before) return;
		await local.drafts.update(d.id, { tried: d.tried ?? { name: d.name, note: d.note } });
		try {
			await offer(d);
		} catch (err) {
			// It says what it waits for: a connection, or another version of the server.
			const oldServer = err instanceof ApiError && err.code === 'no_drafts';
			if (oldServer) await local.drafts.update(d.id, { oldServer });
			throw err;
		}
		await local.drafts.update(d.id, { sent: true, oldServer: false });
	}
	await engine.pull(d.ws);
	await settle(d.id);
}

/** How long a draft waits for a server that has no drafts to be brought up to date, in seconds. */
const NO_DRAFTS = 600;
/** When to try each such draft again, so that its list is not sent with every edit. */
const notBefore = new Map<string, number>();

/** Whether the server answers what is asked of it here: anything but that it is not there. */
async function there(ask: () => Promise<{ data?: unknown; error?: unknown; response: Response }>) {
	try {
		await call(reach(ask));
		return true;
	} catch (err) {
		if (err instanceof ApiError && err.status === 404) return false;
		throw err;
	}
}

/**
 * A server older than this app has no drafts, and answers as if what was asked
 * for were gone. The draft waits then: the server will know them in time.
 */
function tooOld(d: WaitingDraft): ApiError {
	notBefore.set(d.id, Date.now() + NO_DRAFTS * 1000);
	return new ApiError(
		'no_drafts',
		'This server does not have drafts yet. The draft is on this device until it does.',
		503,
		NO_DRAFTS
	);
}

async function offer(d: WaitingDraft): Promise<void> {
	const list = await local.draftLists.get(d.id);
	if (!list) throw new ApiError('gone', 'What is in this draft is no longer on this device.', 400);
	const path = { libraryId: d.ws, projectId: d.project };
	for (let round = 0; round < ROUNDS; round++) {
		const answer = await reach(() =>
			api.POST('/libraries/{libraryId}/projects/{projectId}/drafts', {
				params: { path },
				body: {
					id: d.id,
					name: d.name,
					note: d.note,
					made_at: d.madeAt,
					...(engine.user ? { user: engine.user } : {}),
					book: d.book,
					sections: list.sections.map((s) => ({
						id: s.id,
						parent_id: s.parentId,
						kind: s.kind,
						role: s.role,
						title: s.title,
						synopsis: s.synopsis,
						numbered: s.numbered,
						included: s.included,
						sort_key: s.sortKey,
						hash: s.hash
					}))
				}
			})
		);
		if (answer.response.status !== 409 || answer.error?.error !== 'texts_missing') {
			if (answer.response.status === 404) {
				const path = { libraryId: d.ws, projectId: d.project };
				const project = () =>
					api.GET('/libraries/{libraryId}/projects/{projectId}', { params: { path } });
				if (await there(project)) throw tooOld(d);
			}
			await call(Promise.resolve(answer));
			return;
		}
		await sendTexts(d, (answer.error as Schemas['DraftRefused']).missing ?? []);
	}
	throw new ApiError('texts_missing', 'The server did not keep what was sent.', 503);
}

async function reach<T>(ask: () => Promise<T>): Promise<T> {
	try {
		return await ask();
	} catch {
		throw new ApiError('network', 'Preston could not reach the server. Check your connection.', 0);
	}
}

async function sendTexts(d: WaitingDraft, missing: string[]): Promise<void> {
	const here = await textsHere(d.project, missing);
	if (here.size < missing.length)
		throw new ApiError('gone', 'Some of the text of this draft is no longer on this device.', 400);
	let batch: { hash: string; text: string }[] = [];
	let size = 0;
	const send = async () => {
		if (!batch.length) return;
		const texts = batch;
		[batch, size] = [[], 0];
		await call(
			api.POST('/libraries/{libraryId}/projects/{projectId}/draft-texts', {
				params: { path: { libraryId: d.ws, projectId: d.project } },
				body: { texts }
			})
		);
	};
	for (const [hash, text] of here) {
		const bytes = new TextEncoder().encode(text).length;
		if (batch.length && (size + bytes > BATCH || batch.length >= MOST_TEXTS)) await send();
		batch.push({ hash, text });
		size += bytes;
	}
	await send();
}

/**
 * Once the draft's row is here, the row is what counts: what was changed
 * about it while it was on its way becomes an edit of the row.
 */
async function settle(id: string): Promise<void> {
	const d = await local.drafts.get(id);
	if (!d) return;
	if (!engine.replica(d.ws)?.get('draft', id)) {
		// It may have been thrown away elsewhere before this device heard of it.
		try {
			await call(
				api.GET('/libraries/{libraryId}/drafts/{draftId}', {
					params: { path: { libraryId: d.ws, draftId: id } }
				})
			);
		} catch (err) {
			if (!(err instanceof ApiError) || err.status !== 404) throw err;
			const any = () =>
				api.GET('/libraries/{libraryId}/drafts', {
					params: { path: { libraryId: d.ws }, query: { limit: 1 } }
				});
			if (!(await there(any))) throw tooOld(d);
			await local.drafts.delete(id);
			await prune(d.ws);
		}
		return;
	}
	// The edit is kept before what waits is let go, so that closing the app between
	// the two forgets nothing. Changed again meanwhile, it goes round once more.
	for (let sent = ''; ;) {
		const now = await local.transaction('rw', local.drafts, async () => {
			const latest = await local.drafts.get(id);
			if (latest && said(latest) !== sent) return latest;
			await local.drafts.delete(id);
		});
		if (!now) return;
		sent = said(now);
		const { name, note, deletedAt } = changedHere(now);
		const row = engine.replica(now.ws)?.get('draft', id)?.values;
		const edits: Record<string, unknown> = {};
		if (name !== undefined && name !== row?.name) edits.name = name;
		if (note !== undefined && note !== row?.note) edits.note = note;
		if (deletedAt !== undefined && deletedAt !== (row?.deleted_at ?? null))
			edits.deleted_at = deletedAt;
		if (Object.keys(edits).length)
			await engine.mutate(now.ws, 'draft', id, edits, { undoable: false });
	}
}
const said = (d: WaitingDraft) => JSON.stringify([d.name, d.note, d.deletedAt]);

/** The server read it and will not have it. It stays here, to be sent again or thrown away. */
async function refused(d: WaitingDraft, message: string, status: number): Promise<void> {
	console.warn('Preston: a draft was refused:', message);
	// Its book is gone, or closed to them, so there is no list for it to be in.
	if (status === 404 || !mayReadDrafts(d.ws, d.project)) {
		const kept = await recover([d], message, engine.user ?? '');
		await local.drafts.delete(d.id);
		await prune(d.ws);
		if (kept) await say(`“${d.name}” could not be saved. ${message}`);
		return;
	}
	await local.drafts.update(d.id, { problem: message });
}
