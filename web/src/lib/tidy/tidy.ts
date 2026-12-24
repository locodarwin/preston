// What Tidy lists: links that lead nowhere, pictures and files that are missing, and notes
// with nothing in them. A device knows what it has in the trash; the rest is the server's
// to say (untidy.ts), and what it calls empty is looked at once more here.
import { Doc, applyUpdate } from 'yjs';
import { attachmentOf } from '../attachmentUrl';
import { linkTarget } from '../links';
import { mayEdit } from '../subnotebookRole';
import { hasOnlyText, parentsIn, saysNothing } from '../sync/blankNotes';
import { fromBase64 } from '../sync/docRows';
import { rightNow } from '../sync/deviceClock';
import { engine } from '../sync/engine.svelte';
import type { Note } from '../sync/entities';
import { untidy, type Untidy } from './untidy';

/** A link, picture or file in a note that leads to nothing. */
export interface Lost {
	key: string;
	note: Note;
	kind: 'note' | 'picture' | 'file';
	/** The words of the link or the picture's description, where it has any; for a file in the trash, its name. */
	words: string;
	/** Whether what it leads to can be brought back. */
	inTrash: boolean;
}

/** The words that a text's links and pictures to something have, by what names it in their address. */
function wordsFor(body: string, names: (href: string) => boolean): string {
	for (const m of body.matchAll(/!?\[((?:[^\]\\]|\\.)*)\]\(\s*<?([^)\s>]+)/g))
		if (names(m[2]!)) return m[1]!.replace(/\\(.)/g, '$1').trim();
	return '';
}

/** What the server said is lost, or without a connection, what this device has in the trash. */
export function lostIn(ws: string, said: Untidy | null): Lost[] {
	const replica = engine.replica(ws);
	if (!replica) return [];
	const out = new Map<string, Lost>();
	const add = (noteId: string, kind: Lost['kind'], id: string, inTrash: boolean) => {
		if (!replica.isLive(noteId)) return;
		const note = replica.note(noteId)!;
		const key = `${noteId} ${kind} ${id}`;
		const words =
			kind === 'note'
				? wordsFor(note.body, (href) => linkTarget(href)?.id.toLowerCase() === id)
				: kind === 'picture'
					? wordsFor(note.body, (href) => attachmentOf(href)?.id === id)
					: replica.file(id)?.name || wordsFor(note.body, (href) => href.includes(id));
		out.set(key, { key, note, kind, words, inTrash });
	};
	if (said) {
		// What was put right here since it was asked is right.
		for (const l of said.links)
			if (!replica.isLive(l.target_id)) add(l.note_id, 'note', l.target_id, l.in_trash);
		for (const f of said.files)
			if (f.kind === 'picture' || replica.file(f.id)?.deletedAt !== null)
				add(f.note_id, f.kind, f.id, f.in_trash);
	} else {
		for (const r of replica.liveNotes()) {
			for (const [, href] of String(r.values.body ?? '').matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
				const to = linkTarget(href!)?.id;
				if (to && replica.note(to) && !replica.isLive(to)) add(r.id, 'note', to, true);
			}
			for (const row of replica.rowsOnNote(r.id)) {
				if (row.entity !== 'note_file' || row.values.deleted_at != null) continue;
				const file = String(row.values.file_id);
				if (replica.file(file)?.deletedAt) add(r.id, 'file', file, true);
			}
		}
	}
	return [...out.values()];
}

/** Whether a note has nothing in it as far as this device knows: its text as it is written, not only as it was last sent. */
function nothingHere(
	ws: string,
	id: string,
	parentsOf: (at: string | null) => Set<string>
): boolean {
	const replica = engine.replica(ws);
	const note = replica?.note(id);
	if (!replica || !note || !replica.isLive(id) || !mayEdit(ws, note.subnotebookId)) return false;
	if (
		note.day !== null ||
		note.tags.length ||
		note.body.trim() ||
		!hasOnlyText(ws, id, parentsOf(note.subnotebookId))
	)
		return false;
	const text = new Doc();
	try {
		for (const r of replica.noteUpdates(id)) applyUpdate(text, fromBase64(String(r.values.data)));
		return saysNothing(text);
	} catch {
		return false;
	} finally {
		text.destroy();
	}
}

/** The notes that both the server and this device find nothing in. */
export function emptyNotes(ws: string, said: Untidy | null): Note[] {
	const replica = engine.replica(ws);
	const known = new Map<string | null, Set<string>>();
	const parentsOf = (at: string | null) => {
		const parents = known.get(at) ?? parentsIn(ws, at);
		known.set(at, parents);
		return parents;
	};
	return (said?.empty_notes ?? [])
		.filter((id) => nothingHere(ws, id, parentsOf))
		.map((id) => replica!.note(id)!);
}

/**
 * Puts empty notes in the trash as one step, those that are still empty when asked again
 * now. The server looks a last time as it does it, and one with something in it stays.
 * Gives which went, and what undoes it.
 */
export async function dropEmpty(ws: string, notes: Note[]) {
	const wanted = new Set(notes.map((n) => n.id));
	const still = emptyNotes(ws, await untidy(ws)).filter((n) => wanted.has(n.id));
	const at = rightNow();
	const { done, undo } = engine.track(() =>
		engine.group(async () => {
			for (const n of still)
				await engine.mutate(
					ws,
					'note',
					n.id,
					{ deleted_at: at },
					{ ifBlank: true, keepHistory: true }
				);
		})
	);
	await done;
	return { count: still.length, undo };
}
