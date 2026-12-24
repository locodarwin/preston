import { describe, expect, it } from 'vitest';
import { shapeFrom, type Shape, type ShapeKind, type ShapeStyle } from './model';
import { DEEPEST, groupsAround, treeOf } from './tree';

const row = (id: string, kind: ShapeKind, style: ShapeStyle = {}, sortKey = id): Shape =>
	shapeFrom({ id, kind, style, sortKey, box: { x: 0, y: 0, w: 1, h: 1 } });
const shown = (...rows: Shape[]) => treeOf(rows).shown.map((s) => s.id);

describe('layers and groups', () => {
	it('leave a drawing without any in one layer, in its order', () => {
		const tree = treeOf([row('b', 'rect'), row('a', 'rect')]);
		expect(tree.layers).toHaveLength(1);
		expect(tree.layers[0].shape).toBeNull();
		expect(tree.shown.map((s) => s.id)).toEqual(['a', 'b']);
	});
	it('show what is in one that is gone, or is no group', () => {
		expect(shown(row('a', 'rect', { in: 'gone' }), row('b', 'rect', { in: 'a' }))).toEqual([
			'a',
			'b'
		]);
		expect(shown(row('a', 'rect', { in: 7 as never }), row('b', 'group', { in: 'b' }))).toEqual([
			'a'
		]);
	});
	it('open groups that are in each other, in the same place whatever the order', () => {
		const rows = [
			row('g1', 'group', { in: 'g2' }),
			row('g2', 'group', { in: 'g3' }),
			row('g3', 'group', { in: 'g1' }),
			row('a', 'rect', { in: 'g2' })
		];
		for (const list of [rows, [...rows].reverse()]) {
			const tree = treeOf(list);
			expect(tree.shown.map((s) => s.id)).toEqual(['a']);
			expect(tree.parents.get('g1')).toBeNull();
			expect(groupsAround(tree, 'a')).toEqual(['g2', 'g3', 'g1']);
		}
	});
	it('keep every shape however deep groups go', () => {
		const n = DEEPEST * 4;
		const rows = Array.from({ length: n }, (_, i) => row(`g${i}`, 'group', { in: `g${i + 1}` }));
		const tree = treeOf([...rows, row('a', 'rect', { in: 'g0' })]);
		expect(tree.shown.map((s) => s.id)).toEqual(['a']);
		for (const id of tree.items.keys())
			expect(groupsAround(tree, id).length).toBeLessThanOrEqual(DEEPEST);
	});
	it('count one first layer when two windows each made its row', () => {
		const rows = [
			row('l2', 'layer', { base: true }),
			row('l1', 'layer', { base: true }),
			row('a', 'rect'),
			row('b', 'rect', { in: 'l2' })
		];
		const tree = treeOf(rows);
		expect(tree.layers.map((l) => [l.shape?.id, l.items.length])).toEqual([
			['l1', 1],
			['l2', 1]
		]);
	});
	it('hide and lock all that is in them', () => {
		const tree = treeOf([
			row('l', 'layer', { locked: true }),
			row('g', 'group', { in: 'l', hidden: true }),
			row('a', 'rect', { in: 'g' })
		]);
		expect(tree.items.get('a')).toMatchObject({ hidden: true, locked: true });
		expect(tree.shown).toEqual([]);
		expect(tree.all).toHaveLength(1);
	});
});
