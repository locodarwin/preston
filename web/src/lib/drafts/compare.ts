// What differs between two books: two drafts, or a draft and the book now.
// Sections are known by their IDs, and texts by their hashes, so what is the
// same is never read.
import { local } from '../sync/db';
import { engine } from '../sync/engine.svelte';
import type { BookChanges, BookText, DraftSection, SectionChange } from './types';

type Pair = { before: DraftSection | null; after: DraftSection | null };

/** The hash of an empty text. */
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/**
 * Which section of one is which of the other: by ID, and then those that were
 * made again, as a section is that comes back after it was gone for good.
 * Nothing but the ID is new about them.
 */
function pairs(before: BookText, after: BookText): { list: Pair[]; moved: Set<DraftSection> } {
	const now = new Map(after.sections.map((s) => [s.id, s]));
	const was = new Map(before.sections.map((s) => [s.id, s]));
	const looks = (s: DraftSection) =>
		s.hash === EMPTY && !s.title.trim() ? '' : JSON.stringify([s.kind, s.title, s.hash]);
	const made = new Map<string, DraftSection[]>();
	for (const s of after.sections) {
		if (was.has(s.id) || !looks(s)) continue;
		const list = made.get(looks(s));
		if (list) list.push(s);
		else made.set(looks(s), [s]);
	}
	const became = new Map<string, DraftSection>();
	const gone: DraftSection[] = [];
	for (const s of before.sections) {
		const same = now.get(s.id) ?? made.get(looks(s))?.shift();
		if (same) became.set(s.id, same);
		else gone.push(s);
	}
	const from = new Map([...became].map(([id, s]) => [s.id, was.get(id)!]));
	const list: Pair[] = after.sections.map((s) => ({ before: from.get(s.id) ?? null, after: s }));
	const moved = movedIn(list, before);
	// Each that is gone stands where it was: after whatever came before it and
	// has not gone elsewhere since.
	for (const s of gone) {
		let i = before.sections.indexOf(s) - 1;
		while (i >= 0 && moved.has(before.sections[i])) i--;
		const at = i < 0 ? -1 : list.findIndex((p) => p.before === before.sections[i]);
		list.splice(at + 1, 0, { before: s, after: null });
	}
	return { list, moved };
}

/** Which of some numbers, in this order, are not in the longest run of them that goes up. */
function outOfOrder(list: number[]): Set<number> {
	const ends: number[] = [];
	const prev: number[] = [];
	list.forEach((n, i) => {
		let lo = 0;
		let hi = ends.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (list[ends[mid]] < n) lo = mid + 1;
			else hi = mid;
		}
		prev[i] = lo ? ends[lo - 1] : -1;
		ends[lo] = i;
	});
	const out = new Set(list);
	for (let i = ends.at(-1) ?? -1; i >= 0; i = prev[i]) out.delete(list[i]);
	return out;
}

/** The sections that are under another one, or in another order among those both have. */
function movedIn(list: Pair[], before: BookText): Set<DraftSection> {
	const now = new Map<string, string>();
	for (const p of list) if (p.before && p.after) now.set(p.before.id, p.after.id);
	const place = new Map(before.sections.map((s, i) => [s, i]));
	const moved = new Set<DraftSection>();
	const inside = new Map<string | null, DraftSection[]>();
	for (const { before: b, after: a } of list) {
		if (!b || !a) continue;
		const parent = b.parentId && (now.get(b.parentId) ?? '');
		if (parent !== a.parentId) {
			moved.add(b);
			continue;
		}
		const siblings = inside.get(a.parentId);
		if (siblings) siblings.push(b);
		else inside.set(a.parentId, [b]);
	}
	for (const siblings of inside.values()) {
		const out = outOfOrder(siblings.map((s) => place.get(s)!));
		for (const s of siblings) if (out.has(place.get(s)!)) moved.add(s);
	}
	return moved;
}

const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
const details = ({ synopsis, kind, role, numbered, included }: DraftSection) => ({
	synopsis,
	kind,
	role,
	numbered,
	included
});

export async function compareBooks(before: BookText, after: BookText): Promise<BookChanges> {
	const { list, moved } = pairs(before, after);
	const differ = await differing(list, before, after);
	const sections = list.map(({ before: b, after: a }): SectionChange => ({
		before: b,
		after: a,
		moved: !!b && moved.has(b),
		renamed: !!b && !!a && b.title !== a.title,
		textChanged: !!b && differ.has(b),
		detailsChanged: !!b && !!a && !same(details(b), details(a))
	}));
	const namesChanged = (['title', 'subtitle', 'author'] as const).some(
		(k) => before.names[k] !== after.names[k]
	);
	const nothing = (c: SectionChange) =>
		c.before && c.after && !c.moved && !c.renamed && !c.textChanged && !c.detailsChanged;
	return { sections, namesChanged, same: !namesChanged && sections.every(nothing) };
}

/** The sections whose texts a reader would tell apart. */
async function differing(
	list: Pair[],
	before: BookText,
	after: BookText
): Promise<Set<DraftSection>> {
	const out = new Set<DraftSection>();
	const other = list.filter((p) => p.before && p.after && p.before.hash !== p.after.hash);
	if (!other.length) return out;
	const { blocksOfText } = await import('../components/history/read');
	const { compare } = await import('../components/history/compare');
	const { breather } = await import('./text');
	const breathe = breather();
	for (const { before: b, after: a } of other) {
		await breathe();
		const rows = compare(
			blocksOfText(before.textOf(b!.id)),
			blocksOfText(after.textOf(a!.id))
		).rows;
		if (rows.some((r) => r.kind !== 'same')) out.add(b!);
	}
	return out;
}

/** The words that came and went between two books. Between two drafts it is worked out once. */
export async function wordsChanged(
	before: BookText,
	after: BookText
): Promise<{ added: number; removed: number }> {
	const pair = before.draftId && after.draftId && `${before.draftId}/${after.draftId}`;
	const had = pair && (await local.draftWords.get(pair));
	if (had) return { added: had.added, removed: had.removed };
	const { wordsBetween } = await import('../components/history/read');
	const { breather } = await import('./text');
	const breathe = breather();
	let added = 0;
	let removed = 0;
	for (const { before: b, after: a } of pairs(before, after).list) {
		if (b && a && b.hash === a.hash) continue;
		if (!b || !a) {
			added += a?.words ?? 0;
			removed += b?.words ?? 0;
			continue;
		}
		await breathe();
		const words = wordsBetween(before.textOf(b.id), after.textOf(a.id));
		added += words.added;
		removed += words.removed;
	}
	const ws = pair ? libraryOf(before.draftId!) : null;
	if (pair && ws)
		await local.draftWords
			.put({ pair, ws, added, removed })
			.catch((err) => console.warn('Preston: a count could not be kept:', err));
	return { added, removed };
}

function libraryOf(draftId: string): string | null {
	for (const [ws, replica] of engine.replicas) if (replica.get('draft', draftId)) return ws;
	return null;
}
