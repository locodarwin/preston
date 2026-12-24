import { describe, expect, it } from 'vitest';
import { Board, keysBetween } from './board.svelte';
import { extentOf } from './geometry';
import { shapeFrom, type Shape } from './model';
import { plainPaint, TestHost } from './testhost.svelte';
import { keyBetween } from '../sync/sortkey';

let key: string | null = null;
const box = (id: string, x: number, over: Partial<Shape> = {}): Shape =>
	shapeFrom({
		id,
		kind: 'rect',
		box: { x, y: 0, w: 40, h: 20 },
		sortKey: (key = keyBetween(key, null)),
		...over
	});
function open(...shapes: Shape[]) {
	const host = new TestHost(shapes);
	const board = new Board(host, false);
	board.paint = plainPaint;
	const pick = (...ids: string[]) => {
		board.clear();
		for (const id of ids) board.selection.add(id);
	};
	const order = () => board.tree.shown.map((s) => s.id);
	return { host, board, pick, order };
}

describe('keys between two', () => {
	it('are in order, and as many as asked for', () => {
		for (const [a, b] of [
			[null, null],
			['a0', null],
			[null, 'a0'],
			['a0', 'a1']
		] as const) {
			const keys = keysBetween({ keyBetween }, a, b, 40);
			expect(keys).toHaveLength(40);
			expect([...keys].sort()).toEqual(keys);
			expect(new Set(keys).size).toBe(40);
			if (a) expect(keys[0] > a).toBe(true);
			if (b) expect(keys[39] < b).toBe(true);
		}
	});
});

describe('groups', () => {
	it('hold what was picked where it was, move as one, and come apart as they were', async () => {
		const { board, pick, order, host } = open(
			box('a', 0),
			box('b', 50),
			box('c', 100),
			box('d', 150)
		);
		pick('a', 'b');
		await board.group();
		const [group] = [...board.selection];
		expect(board.title).toBe('Group');
		expect(order()).toEqual(['a', 'b', 'c', 'd']);
		expect(board.target('a')).toBe(group);

		await board.nudge(8, 0);
		expect(board.byId.get('a')!.box.x).toBe(8);
		expect(board.byId.get('b')!.box.x).toBe(58);
		expect(board.byId.get('c')!.box.x).toBe(100);

		await board.ungroup();
		expect(board.byId.has(group)).toBe(false);
		expect(order()).toEqual(['a', 'b', 'c', 'd']);
		expect(board.byId.get('a')!.style).toEqual({});
		// Each was one step.
		for (let i = 0; i < 3; i++) await board.history.undo();
		expect(board.history.canUndo).toBe(false);
		expect(host.shapes.map((s) => s.box.x)).toEqual([0, 50, 100, 150]);
	});
	it('go in groups, and a click goes one deeper at a time', async () => {
		const { board, pick } = open(box('a', 0), box('b', 50), box('c', 100));
		pick('a', 'b');
		await board.group();
		const [inner] = [...board.selection];
		pick(inner, 'c');
		await board.group();
		const [outer] = [...board.selection];
		expect(board.target('a')).toBe(outer);
		board.enter(outer);
		expect(board.target('a')).toBe(inner);
		board.enter(inner);
		expect(board.target('a')).toBe('a');
		expect(board.leave()).toBe(true);
		expect([...board.selection]).toEqual([inner]);
	});
	it('are resized, turned and seen through as one', async () => {
		const { board, pick, host } = open(box('a', 0), box('b', 60));
		pick('a', 'b');
		await board.group();
		const [group] = [...board.selection];
		await board.setBox('w', 200);
		expect(board.box).toEqual({ x: 0, y: 0, w: 200, h: 20 });
		expect(board.byId.get('b')!.box).toEqual({ x: 120, y: 0, w: 80, h: 20 });
		await board.setTurn(90);
		expect(board.turn).toBe(90);
		expect(board.box!.w).toBeCloseTo(20);
		expect(board.box!.h).toBeCloseTo(200);
		await board.setTurn(0);
		expect(board.byId.get('a')!.box).toEqual({ x: 0, y: 0, w: 80, h: 20 });
		await board.setOpacity(0.5);
		expect(board.byId.get(group)!.style.opacity).toBe(0.5);
		expect(host.shapes.find((s) => s.id === 'a')!.style.opacity).toBeUndefined();
	});
	it('that are deleted take what is in them and the lines on it, and undo brings it all back', async () => {
		const { board, pick } = open(
			box('a', 0),
			box('b', 60),
			box('c', 120),
			box('l', 0, { kind: 'arrow', fromId: 'b', toId: 'c' })
		);
		pick('a', 'b');
		await board.group();
		await board.remove();
		expect([...board.byId.keys()]).toEqual(['c']);
		await board.history.undo();
		expect(board.byId.size).toBe(5);
	});
	it('are copied with groups of their own', async () => {
		const { board, pick } = open(
			box('a', 0),
			box('b', 60),
			box('l', 0, { kind: 'arrow', fromId: 'a', toId: 'b' })
		);
		pick('a', 'b', 'l');
		await board.group();
		await board.duplicate();
		const [copy] = [...board.selection];
		const inside = board.tree.items.get(copy)!.items.map((i) => i.shape);
		expect(inside).toHaveLength(3);
		const line = inside.find((s) => s.kind === 'arrow')!;
		expect(inside.map((s) => s.id)).toContain(line.fromId);
		expect(inside.map((s) => s.id)).toContain(line.toId);
		expect(inside[0].box.x).toBe(16);
	});
});

describe('layers', () => {
	it('are made, take new shapes, and are put in order', async () => {
		const { board, pick, order } = open(box('a', 0), box('b', 60));
		expect(board.tree.layers.map(board.layerName)).toEqual(['Layer 1']);
		const top = await board.addLayer();
		expect(board.tree.layers.map(board.layerName)).toEqual(['Layer 1', 'Layer 2']);
		await board.make([board.usual('ellipse', [0, 0])]);
		expect(board.tree.layers[1].items).toHaveLength(1);
		const [made] = [...board.selection];
		expect(order()).toEqual(['a', 'b', made]);
		await board.step(top!, false);
		expect(order()).toEqual([made, 'a', 'b']);
		pick('a');
		await board.toLayer(board.tree.layers[0]);
		expect(order()).toEqual([made, 'a', 'b']);
		expect(board.homeOfPicked).toBe(top);
	});
	it('hide and lock what is in them', async () => {
		const { board, pick, order, host } = open(box('a', 0));
		await board.addLayer();
		const [first, second] = board.tree.layers;
		await board.mark(first, { hidden: true }, '');
		expect(order()).toEqual([]);
		await board.mark(board.tree.layers[0], { hidden: false, locked: true }, '');
		pick('a');
		expect(board.picked).toHaveLength(1);
		expect(board.free).toHaveLength(0);
		await board.nudge(8, 0);
		await board.remove();
		expect(board.byId.get('a')!.box.x).toBe(0);
		await board.mark(second, { locked: true }, '');
		expect(await board.make([board.usual('rect', [0, 0])])).toBe(false);
		expect(host.failed).toHaveLength(1);
	});
	it('stay at least one', async () => {
		const { board, host } = open(box('a', 0));
		await board.removeLayer(board.tree.layers[0]);
		expect(host.failed).toHaveLength(1);
		const id = await board.addLayer();
		await board.removeLayer(board.tree.layers.find((l) => l.shape?.id === id)!);
		expect(board.tree.layers).toHaveLength(1);
		expect(board.byId.has('a')).toBe(true);
	});
	it('shapes are dragged between groups and layers, never into themselves', async () => {
		const { board, pick, order } = open(box('a', 0), box('b', 60), box('c', 120));
		pick('a', 'b');
		await board.group();
		const [group] = [...board.selection];
		board.clear();
		await board.drop('c', group, 'into');
		expect(board.tree.items.get(group)!.items.map((i) => i.shape.id)).toEqual(['a', 'b', 'c']);
		await board.drop(group, 'a', 'above');
		expect(board.tree.parents.get(group)).toBeNull();
		await board.drop('c', group, 'below');
		expect(order()).toEqual(['c', 'a', 'b']);
		await board.step('c', true);
		expect(order()).toEqual(['a', 'b', 'c']);
	});
});

describe('placing', () => {
	it('lines up and spaces out groups as if each were one shape', async () => {
		const { board, pick } = open(
			box('a', 0),
			box('b', 30, { box: { x: 30, y: 50, w: 10, h: 10 } }),
			box('c', 200, { box: { x: 200, y: 7, w: 20, h: 20 } }),
			box('d', 90, { box: { x: 90, y: 90, w: 10, h: 10 } })
		);
		pick('a', 'b');
		await board.group();
		const [group] = [...board.selection];
		pick(group, 'c', 'd');
		expect(board.units).toBe(3);
		await board.align('top');
		expect(['a', 'b', 'c', 'd'].map((id) => board.byId.get(id)!.box.y)).toEqual([0, 50, 0, 0]);
		await board.space(true);
		// 0..40, then 10 wide, then 200..220: 150 of room between them, in two.
		expect(board.byId.get('d')!.box.x).toBe(115);
	});
	it('sets exact numbers, and lines go with what they join', async () => {
		const { board, pick } = open(box('a', 0), box('b', 60));
		pick('a');
		await board.setBox('x', 12.5);
		await board.setBox('h', 64);
		await board.setTurn(-30);
		expect(board.byId.get('a')).toMatchObject({
			box: { x: 12.5, y: 0, w: 40, h: 64 },
			style: { turn: -30 }
		});
		pick('a', 'b');
		await board.join();
		expect(board.single).toMatchObject({ kind: 'arrow', fromId: 'a', toId: 'b' });
	});
	it('flips about the middle of all of it, turned or not', async () => {
		const { board, pick } = open(box('a', 0, { style: { turn: 30 } }), box('b', 100));
		pick('a', 'b');
		const before = board.leaves.map((s) => extentOf(s, board.byId));
		await board.flip(true);
		expect(board.byId.get('a')!.style).toMatchObject({ turn: -30, flipX: true });
		await board.flip(true);
		board.leaves.forEach((s, i) => {
			const now = extentOf(s, board.byId);
			for (const k of ['x', 'y', 'w', 'h'] as const) expect(now[k]).toBeCloseTo(before[i][k]);
		});
	});
	it('to the front and back stays in its group', async () => {
		const { board, pick, order } = open(box('a', 0), box('b', 50), box('c', 100));
		pick('a', 'b');
		await board.group();
		pick('a');
		await board.order(true);
		expect(order()).toEqual(['b', 'a', 'c']);
		pick('c');
		await board.order(false);
		expect(order()).toEqual(['c', 'b', 'a']);
	});
});

describe('two windows', () => {
	it('undo takes back only what this one did', async () => {
		const { board, host, pick } = open(box('a', 0, { style: { fill: 'blue' } }));
		pick('a');
		await board.nudge(8, 0);
		await board.restyle({ stroke: '#ff0000' }, '');
		// Another window writes words, and a newer app a style this one doesn't know.
		await host.write([
			{ id: 'a', set: { text: 'Theirs', style: { fill: null, later: 1 } as never } }
		]);
		await board.history.undo();
		await board.history.undo();
		expect(board.byId.get('a')).toMatchObject({ text: 'Theirs', box: { x: 0 } });
		expect(board.byId.get('a')!.style).toEqual({ later: 1 });
	});
	it('a shape put in a group someone deletes is still there', async () => {
		const { board, host, pick } = open(box('a', 0), box('b', 50));
		pick('a', 'b');
		await board.group();
		const [group] = [...board.selection];
		await host.write([{ id: group, gone: true }]);
		expect(board.tree.shown.map((s) => s.id)).toEqual(['a', 'b']);
		expect(board.target('a')).toBe('a');
	});
});
