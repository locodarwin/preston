// Which sections of a book are chosen for an export: choosing one chooses
// everything in it. Pure, so the rules are tested without a page.
import { under } from '../../book/tree';
import type { SectionKind } from '../../book/types';

interface Row {
	id: string;
	parentId: string | null;
	included: boolean;
}

/** Those to choose from: what is left out of the book, itself or by what it is in, is not. */
export function choosable<T extends Row>(rows: readonly T[]): T[] {
	const out = new Set(
		rows
			.filter((r) => !r.included)
			.flatMap((r) => [r.id, ...under([...rows], r.id).map((x) => x.id)])
	);
	return rows.filter((r) => !out.has(r.id));
}

/** The choice after one is turned on or off. */
export function choose(rows: readonly Row[], chosen: ReadonlySet<string>, id: string, on: boolean) {
	const next = new Set(chosen);
	const parentOf = new Map(rows.map((r) => [r.id, r.parentId]));
	for (const x of [id, ...under([...rows], id).map((r) => r.id)])
		if (on) next.add(x);
		else next.delete(x);
	// What it is in is chosen when all of it is, and not otherwise.
	for (let up = parentOf.get(id); up; up = parentOf.get(up)) {
		const inside = rows.filter((r) => r.parentId === up);
		if (inside.every((r) => next.has(r.id))) next.add(up);
		else next.delete(up);
	}
	return next;
}

/** The sections something in which is chosen, though not all of it. */
export function partlyChosen(rows: readonly Row[], chosen: ReadonlySet<string>): Set<string> {
	const parentOf = new Map(rows.map((r) => [r.id, r.parentId]));
	const out = new Set<string>();
	for (const id of chosen)
		for (let up = parentOf.get(id); up && !out.has(up); up = parentOf.get(up))
			if (!chosen.has(up)) out.add(up);
	return out;
}

/** How many chapters or scenes the choice has: "2 chapters", "1 scene". */
export function countWords(rows: readonly { kind: SectionKind }[]): string {
	const say = (n: number, one: string) =>
		`${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`;
	const of = (kind: SectionKind) => rows.filter((r) => r.kind === kind).length;
	if (of('scene')) return say(of('scene'), 'scene');
	if (of('chapter')) return say(of('chapter'), 'chapter');
	return say(rows.length, 'section');
}
