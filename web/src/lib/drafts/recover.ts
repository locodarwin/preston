// A draft that can go nowhere: the server will not have it and its book is
// gone from this device, or the device's copy is about to go. What it says is
// put in Recovered text, as one thing, so no word goes with it.
import { sectionName } from '../book/names';
import { local, type WaitingDraft } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import { recoveredDB, type Part } from '../recovered/store';
import { textsHere } from './keep';

/** Puts what drafts say in Recovered text. The drafts stay where they are. */
export async function recover(waiting: WaitingDraft[], why: string, user: string): Promise<number> {
	let kept = 0;
	for (const d of waiting) {
		const op = `draft:${d.id}`;
		const had = await recoveredDB.texts.where('user').equals(user).toArray();
		if (had.some((r) => r.ops.includes(op))) continue;
		const sections = (await local.draftLists.get(d.id))?.sections ?? [];
		const texts = await textsHere(d.project, [...new Set(sections.map((s) => s.hash))]);
		const parts: Part[] = [];
		if (d.note.trim()) parts.push({ label: 'Note', text: d.note });
		for (const s of sections) {
			const text = [s.synopsis, texts.get(s.hash) ?? ''].filter((t) => t.trim()).join('\n\n');
			if (text) parts.push({ label: sectionName(s), text });
		}
		if (!parts.length) continue;
		await recoveredDB.texts.add({
			user,
			ws: d.ws,
			key: op,
			kind: 'project',
			name: d.name,
			where: d.book.title,
			at: d.madeAt,
			why,
			parts,
			ops: [op],
			updates: []
		});
		kept++;
	}
	return kept;
}

/** Keeps the drafts of a library this person is no longer in that were never sent. */
export async function keepWaiting(ws: string): Promise<void> {
	const waiting = await local.drafts.where('ws').equals(ws).toArray();
	const unsent = waiting.filter((d) => !d.sent);
	const kept = await recover(unsent, 'You are no longer in this library.', engine.user ?? '');
	if (kept) await say('A draft was not sent before you left a library.');
}

export async function say(message: string): Promise<void> {
	const { sayRecovered } = await import('../recovered/notice');
	await sayRecovered(engine.user ?? '', message);
}
