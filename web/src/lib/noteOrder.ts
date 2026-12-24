// The order in which a list shows its notes: those pinned first, then by hand or as its
// subnotebook says. Pure: noteOrder.spec.ts tries it.
import { noteTitle } from './notes';
import type { Note, SortBy } from './sync/entities';
import type { Replica } from './sync/replica.svelte';
import { bySortKey } from './sync/sortkey';

export const SORT_NAMES: Record<SortBy, string> = {
	hand: 'By hand',
	name: 'By name',
	changed: 'Last changed first',
	made: 'Newest first'
};

/** What is said where notes would be put in an order that something else decides. */
export const SORTED_MESSAGE = 'These notes are sorted. Sort them by hand to put them in an order.';

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const newest = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

/** The pinned ones first, each part as it was. */
export const pinnedFirst = (notes: Note[]): Note[] => [
	...notes.filter((n) => n.pinnedAt),
	...notes.filter((n) => !n.pinnedAt)
];

/** Notes, given by hand, as they are shown. `changed` says when one last was. */
export function inOrder(notes: Note[], by: SortBy, changed: (id: string) => string): Note[] {
	if (by === 'hand') return pinnedFirst(notes);
	const of = new Map(
		notes.map((n) => [
			n.id,
			by === 'name' ? noteTitle(n) : by === 'made' ? n.createdAt : changed(n.id)
		])
	);
	const compare = by === 'name' ? names.compare : newest;
	return pinnedFirst([...notes].sort((a, b) => compare(of.get(a.id)!, of.get(b.id)!)));
}

/** The notes of a subnotebook, or of Unfiled, as they are listed. */
export function listedNotes(replica: Replica, subnotebookId: string | null): Note[] {
	if (subnotebookId === null) return pinnedFirst(replica.unfiled());
	const by = replica.anySubnotebook(subnotebookId)?.sortBy ?? 'hand';
	return inOrder(replica.notes(subnotebookId), by, (id) => replica.noteSaid(id));
}

/**
 * The keys that a note goes between to be before or after another, by hand. Pinned notes
 * stay above the rest: one dropped among those of the other kind goes to the near end of its own.
 */
export function keysBeside(
	siblings: Note[],
	note: Note,
	onto: Note,
	where: 'before' | 'after'
): { before: string | null; after: string | null } {
	const all = siblings.filter((n) => n.id !== note.id).sort(bySortKey);
	const own = all.filter((n) => !n.pinnedAt === !note.pinnedAt);
	let by = onto;
	if (!own.includes(onto) && own.length) {
		by = note.pinnedAt ? own.at(-1)! : own[0];
		where = note.pinnedAt ? 'after' : 'before';
	}
	const at = all.findIndex((n) => n.id === by.id) + (where === 'after' ? 1 : 0);
	return { before: all[at - 1]?.sortKey ?? null, after: all[at]?.sortKey ?? null };
}
