// What someone else wrote on this device and never sent, when another person signs
// in: it is not theirs to send or to see, so it goes to Recovered text, where only
// whoever wrote it finds it. Loaded only when there is some.
import { leftUnsent, local, once, picturesHere, type Pending, type StoredRow } from '../sync/db';
import {
	draftId,
	draftsOf,
	draftsOfOthers,
	dropDrafts,
	type CommentDraft
} from '../sync/commentDrafts';
import { engine } from '../sync/engine.svelte';
import { dropHeld, held } from '../sync/held';
import { Clock } from '../sync/hlc';
import * as journal from '../sync/journal';
import { upgrade } from '../sync/outbox';
import { Replica } from '../sync/replica.svelte';
import { keep, lostFile } from './keep';

const NOT_SENT = 'Someone else signed in on this device before it was sent.';
const NOT_POSTED = 'Someone else signed in on this device before it was posted.';

/** The notebook as this device knows it: what is open here, or what it holds. */
async function replicaOf(ws: string, named: StoredRow[]): Promise<Replica> {
	const open = engine.replica(ws);
	if (open) return open;
	const replica = new Replica(ws, new Clock('recovered'));
	const rows = await local.rows.where('ws').equals(ws).toArray();
	const here = new Set(rows.map((r) => `${r.entity}/${r.id}`));
	const more = named.filter((r) => r.ws === ws && !here.has(`${r.entity}/${r.id}`));
	replica.replaceAll([...rows, ...more]);
	return replica;
}

/** A comment not posted yet, as the edit that would have posted it. */
export const asEdit = (d: CommentDraft, why = NOT_POSTED) => ({
	op: {
		opId: `draft:${d.ws}:${d.note}:${d.on}:${d.anchor ?? ''}:${d.at}`,
		entity: 'note_comment' as const,
		id: `${d.on}:${d.note}:${d.at}`,
		hlc: `${d.at}-0000-draft`,
		fields: { note_id: d.note, body: d.text }
	},
	why
});

/**
 * Puts what anyone but `me` left here into their Recovered text, and takes it from
 * where it waited. What does not say who made it is `owner`'s, whose copy this is.
 */
export async function keepOthers(me: string, owner: string | null): Promise<void> {
	const waiting = held();
	const theirs = (await leftUnsent())
		.map((p) => ({ ...p, user: p.user ?? owner ?? me }))
		.filter((p) => p.user !== me);
	const heldBack = waiting && waiting.user !== me ? waiting.edits : [];
	const edits: (Pending & { user: string })[] = [
		...heldBack.map((p) => ({ ...p, user: waiting!.user })),
		...theirs
	] as (Pending & { user: string })[];
	const drafts = draftsOfOthers(me);
	for (const user of new Set([...edits, ...drafts].map((x) => x.user))) {
		const own = once(edits.filter((p) => p.user === user));
		const written = drafts.filter((d) => d.user === user);
		for (const ws of new Set([...own, ...written].map((x) => x.ws))) {
			const replica = await replicaOf(ws, waiting?.rows ?? []);
			await keep(
				user,
				ws,
				[
					...own.filter((p) => p.ws === ws).map((p) => ({ op: upgrade(p) ?? p.op, why: NOT_SENT })),
					...written.filter((d) => d.ws === ws).map((d) => asEdit(d))
				],
				replica
			);
		}
	}
	// It is kept: only now does it go from here.
	if (heldBack.length) dropHeld();
	if (drafts.length) dropDrafts((d) => d.user !== me);
	await dropEdits(theirs);
	for (const { id, user, ws } of await picturesHere()) {
		if (!user || user === me) continue;
		const p = await local.pictures.get(id);
		if (p) await keep(user, ws, [lostFile(p, NOT_SENT)]);
		await local.pictures.delete(id);
	}
}

/** Takes edits that are kept in Recovered text from where they wait to be sent. */
export async function dropEdits(edits: Pending[]) {
	const gone = new Set(edits.map((p) => p.op.opId));
	if (!gone.size) return;
	journal.dropEdits(gone);
	await local.outbox.filter((p) => gone.has(p.op.opId)).delete();
}

/** Whether what a comment is being written on is still there. */
function hasPlace(d: CommentDraft): boolean {
	const replica = engine.replica(d.ws);
	if (!replica) return engine.isIn(d.ws);
	// Not here yet is not gone.
	if (!engine.hasCopy(d.ws)) return true;
	const there = (entity: 'note' | 'note_thread' | 'note_comment', id: string) => {
		const row = replica.get(entity, id);
		return !!row && row.values.deleted_at == null;
	};
	const [on, id] = d.on.split(':');
	return (
		there('note', d.note) &&
		(on !== 'reply' || there('note_thread', id)) &&
		(on !== 'edit' || there('note_comment', id))
	);
}

/** Puts a person's comments on what is gone in Recovered text; says which. */
export async function keepUnpostable(user: string): Promise<CommentDraft[]> {
	const lost = draftsOf(user).filter((d) => !hasPlace(d));
	for (const ws of new Set(lost.map((d) => d.ws)))
		await keep(
			user,
			ws,
			lost.filter((d) => d.ws === ws).map((d) => asEdit(d, 'What it was on is gone.')),
			await replicaOf(ws, [])
		);
	const ids = new Set(lost.map(draftId));
	if (ids.size) dropDrafts((d) => d.user === user && ids.has(draftId(d)));
	return lost;
}
