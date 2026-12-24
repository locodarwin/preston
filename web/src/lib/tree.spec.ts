import { describe, expect, it } from 'vitest';
import { byParent, comeBack, outermost, under } from './tree';

/** Rows written as "id parent", or "id" for one at the top. */
const rows = (...lines: string[]) =>
	lines.map((line) => {
		const [id, parentId = null] = line.split(' ');
		return { id: id!, parentId, deletedAt: null as string | null };
	});
const ids = (list: { id: string }[]) => list.map((x) => x.id);
const TREE = rows('a', 'b a', 'c b', 'd a', 'e');

describe('a tree in a flat list', () => {
	it('says what is under a row, and ends on a loop', () => {
		expect(ids(under(TREE, 'a'))).toEqual(['b', 'c', 'd']);
		expect(ids(under(rows('a b', 'b a'), 'a'))).toEqual(['b']);
	});

	it('has a row at the top whose own is not there', () => {
		const kids = byParent(rows('a', 'b a', 'c gone'));
		expect(ids(kids.get(null)!)).toEqual(['a', 'c']);
		expect(ids(kids.get('a')!)).toEqual(['b']);
	});

	it('says which of those picked are not inside another picked', () => {
		expect(ids(outermost(TREE, ['c', 'a', 'e', 'nowhere']))).toEqual(['a', 'e']);
		expect(ids(outermost(TREE, ['c', 'd']))).toEqual(['c', 'd']);
		expect(ids(outermost(rows('a b', 'b a'), ['a']))).toEqual(['a']);
	});

	it('brings a row back with what is above it and what went with it', () => {
		const at = (time: string, list: typeof TREE, ...of: string[]) =>
			list.map((x) => (of.includes(x.id) ? { ...x, deletedAt: time } : x));
		const all = at('2', at('1', TREE, 'c'), 'a', 'b', 'd');
		expect(ids(comeBack(all, all[1], (x) => x.deletedAt))).toEqual(['a', 'b']);
		expect(ids(comeBack(all, all[2], (x) => x.deletedAt))).toEqual(['a', 'b', 'c']);
	});
});
