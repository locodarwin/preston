// Notes as lists: the tree with what is folded away left out, and what a
// search finds. Pure, and quick enough for thousands: noteList.spec.ts tries
// 2,000.
import { noteTitle } from '../../notes';
import { score } from '../../search';
import type { Note } from '../../sync/entities';

/** How deep notes nest, as the server holds them to. */
const MAX_DEPTH = 64;

export interface TreeItem {
	note: Note;
	/** 0 at the top. */
	depth: number;
	/** The note it is shown under, or null at the top. */
	parent: string | null;
	/** How many notes are right under it, and at every depth. */
	kids: number;
	under: number;
	/** Its place among its siblings, from 1, and how many there are. */
	place: number;
	of: number;
}

/** Each note's notes under it, in order; the top's under null. A note whose parent is not here is at the top. */
export function childrenOf(notes: Note[]): Map<string | null, Note[]> {
	const ids = new Set(notes.map((p) => p.id));
	const out = new Map<string | null, Note[]>();
	for (const p of notes) {
		const parent = p.parentId !== null && ids.has(p.parentId) ? p.parentId : null;
		const list = out.get(parent);
		if (list) list.push(p);
		else out.set(parent, [p]);
	}
	return out;
}

/** The notes shown, from top to bottom: what is under one that is not open is left out. */
export function treeItems(notes: Note[], isOpen: (id: string) => boolean): TreeItem[] {
	const children = childrenOf(notes);
	const seen = new Set<string>();
	const out: TreeItem[] = [];
	const walk = (note: Note, depth: number, parent: string | null, place: number, of: number) => {
		seen.add(note.id);
		const kids = depth < MAX_DEPTH ? (children.get(note.id) ?? []) : [];
		const item: TreeItem = { note, depth, parent, kids: kids.length, under: 0, place, of };
		const at = out.push(item);
		for (const [i, k] of kids.entries())
			if (!seen.has(k.id)) item.under += 1 + walk(k, depth + 1, note.id, i + 1, kids.length);
		if (!isOpen(note.id)) out.length = at;
		return item.under;
	};
	const tops = children.get(null) ?? [];
	for (const [i, p] of tops.entries()) walk(p, 0, null, i + 1, tops.length);
	// Two devices can each move one of a pair under the other: neither is
	// under the top until the server has refused one, and both show there.
	if (seen.size < notes.length)
		for (const p of notes) if (!seen.has(p.id)) walk(p, 0, null, tops.length, tops.length);
	return out;
}

/** The notes above one, from the top down. */
export function above(byId: Map<string, Note>, note: Note): Note[] {
	const out: Note[] = [];
	for (let at = byId.get(note.parentId ?? ''); at && out.length < MAX_DEPTH;) {
		if (at.id === note.id || out.includes(at)) break;
		out.unshift(at);
		at = byId.get(at.parentId ?? '');
	}
	return out;
}

export interface FoundNote {
	note: Note;
	/** How well it matched, as search.ts scores: 100 for its whole title. */
	s: number;
	/** Some of its text around the words, when only its text has them. */
	text?: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Some text around a match, on one line, without Markdown's marks. */
function around(body: string, at: number): string {
	const from = Math.max(0, at - 30);
	const some = body
		.slice(from, at + 90)
		.replace(/\]\([^)]*\)?/g, '')
		.replace(/[#*_`>[\]|]+/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	return (from ? '…' : '') + some + (at + 90 < body.length ? '…' : '');
}

/** What a search finds, best first: titles, then other names, then text. */
export function findNotes(notes: Note[], words: string, most = 50): FoundNote[] {
	const q = words.trim().toLowerCase();
	if (!q) return [];
	const named: { note: Note; s: number }[] = [];
	const rest: Note[] = [];
	for (const note of notes) {
		let s = score(noteTitle(note), q);
		for (const name of note.aliases) s = Math.max(s, score(name, q) * 0.95);
		if (s) named.push({ note, s });
		else rest.push(note);
	}
	named.sort((a, b) => b.s - a.s || noteTitle(a.note).localeCompare(noteTitle(b.note)));
	const out: FoundNote[] = named.slice(0, most);
	const inText = new RegExp(escape(q), 'i');
	for (const note of rest) {
		if (out.length >= most) break;
		const at = note.body.search(inText);
		if (at >= 0) out.push({ note, s: 30, text: around(note.body, at) });
	}
	return out;
}
