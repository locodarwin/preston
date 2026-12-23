// The number a chapter has on the page is the number it has in the contents
// and in every file made of the book. The contents ask place() too; an export
// counts for itself, from a tree of its own, so here it is held to the page.
import { describe, expect, it } from 'vitest';
import { mayHold, treeOf, type SectionNode } from '../book/tree';
import type { Book, BookSection, SectionKind, SectionRole } from '../book/types';
import { Notices } from '../export/job';
import { chooseSections, type ChosenSection } from '../export/order';
import { place } from './outline';
import { random } from './sample';
import type { SectionRow } from './source';

let made = 0;
const row = (
	parentId: string | null,
	kind: SectionKind,
	more: Partial<SectionRow> = {}
): SectionRow => {
	const id = `s${String(++made).padStart(5, '0')}`;
	return {
		id,
		parentId,
		kind,
		role: '',
		title: '',
		numbered: true,
		included: true,
		sortKey: id,
		...more
	} as SectionRow;
};

function exported(rows: SectionRow[]) {
	const section = (n: SectionNode<SectionRow>): BookSection =>
		({ ...n.section, children: n.children.map(section) }) as unknown as BookSection;
	const book = { title: 'Low Water', language: 'en', sections: treeOf(rows).map(section) };
	const out: Record<string, number> = {};
	const walk = (all: ChosenSection[]) => {
		for (const c of all) {
			if (c.number !== null) out[c.section.id] = c.number;
			walk(c.children);
		}
	};
	walk(chooseSections(book as unknown as Book, {}, new Notices()));
	return out;
}
const onPage = (rows: SectionRow[]) =>
	Object.fromEntries(place(rows).flatMap((p) => (p.number === null ? [] : [[p.row.id, p.number]])));

describe('the numbers of parts and chapters', () => {
	it('are the same on the page and in an export', () => {
		const p1 = row(null, 'part');
		const inner = row(p1.id, 'part');
		const out = row(p1.id, 'chapter', { included: false });
		const p2 = row(null, 'part', { included: false });
		const p3 = row(null, 'part');
		const one = row(p1.id, 'chapter');
		const two = row(inner.id, 'chapter');
		const three = row(p3.id, 'chapter');
		const rows = [
			row(null, 'matter', { role: 'dedication', sortKey: 'a' }),
			row(null, 'chapter', { role: 'prologue', sortKey: 'b' }),
			...[p1, inner, out, p2, p3, one, two, three],
			row(out.id, 'scene'),
			row(p1.id, 'chapter', { role: 'interlude', sortKey: 'b' }),
			row(p1.id, 'chapter', { numbered: false, sortKey: 'c' }),
			row(p2.id, 'chapter'),
			row(null, 'chapter', { role: 'epilogue' })
		];
		expect(onPage(rows)).toEqual({
			[p1.id]: 1,
			[inner.id]: 2,
			[p3.id]: 3,
			[one.id]: 2,
			[two.id]: 1,
			[three.id]: 3
		});
		expect(exported(rows)).toEqual(onPage(rows));
	});

	it('are the same in any book', () => {
		const roles: SectionRole[] = ['', '', '', 'prologue', 'interlude', 'epilogue'];
		let numbered = 0;
		for (let seed = 0; seed < 300; seed++) {
			const r = random(seed);
			const pick = <T>(all: readonly T[]) => all[Math.floor(r() * all.length)];
			const rows: SectionRow[] = [];
			for (let i = 0; i < 40; i++) {
				const kind = pick(['part', 'chapter', 'chapter', 'scene', 'matter'] as const);
				const into = pick([null, ...rows]);
				if (!mayHold(into?.kind ?? null, kind)) continue;
				rows.push(
					row(into?.id ?? null, kind, {
						role: kind === 'matter' ? 'other' : kind === 'chapter' ? pick(roles) : '',
						numbered: r() < 0.85,
						included: r() < 0.85
					})
				);
			}
			if (!rows.some((x) => x.included && !x.parentId)) continue;
			numbered += Object.keys(onPage(rows)).length;
			expect(exported(rows)).toEqual(onPage(rows));
		}
		expect(numbered).toBeGreaterThan(900);
	});
});
