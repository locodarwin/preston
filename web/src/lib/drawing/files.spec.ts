// Curves on the board, files opened as shapes, and drawings saved as files.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keyBetween } from '../sync/sortkey';
import { inShape } from './arrange';
import { Board } from './board.svelte';
import { shapeFrom, type Shape } from './model';
import { drawingOfFile, groupOfFile, noticeWords, removedFrom } from './open';
import { partsOf } from './path';
import { svgOf } from './save';
import { PictureCleaner, TIME, workers } from './svg/away';
import { ended, inPage } from './svg/testport';
import { readXml } from './svg/xml';
import { plainPaint, TestHost } from './testhost.svelte';
import { treeOf } from './tree';

beforeEach(() => {
	workers.start = inPage();
	ended.length = 0;
});

function open(...shapes: Shape[]) {
	const host = new TestHost(shapes);
	const board = new Board(host, false);
	board.paint = plainPaint;
	return { host, board };
}
const file = (inside: string, name = 'Shed plan.svg') =>
	new File(
		[`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">${inside}</svg>`],
		name,
		{
			type: 'image/svg+xml'
		}
	);
const path = (over: Partial<Shape> = {}) =>
	shapeFrom({
		...{ id: 'p', kind: 'path', sortKey: keyBetween(null, null) },
		box: { x: 0, y: 0, w: 100, h: 100 },
		points: [[0], [0, 0], [100, 0], [100, 100]],
		...over
	});

describe('the points of a curve', () => {
	it('move alone, also on one that is turned and flipped', async () => {
		const { board, host } = open(path({ style: { turn: 90, flipX: true } }));
		board.selection.add('p');
		await board.editPoints();
		const where = () => {
			const s = host.shapes[0];
			return partsOf(s)[0].nodes.map((n) => inShape(s, n.at, true));
		};
		const before = where();
		board.node = { part: 0, node: 1 };
		await board.movePoint(60, 20);
		const after = where();
		for (const i of [0, 2])
			for (const k of [0, 1]) expect(after[i][k]).toBeCloseTo(before[i][k], 0);
		expect(after[1]).not.toEqual(before[1]);
		await board.history.undo();
		expect(where()).toEqual(before);
	});
	it('are added, smoothed, and taken away until nothing is left', async () => {
		const { board, host } = open(path());
		board.selection.add('p');
		await board.editPoints();
		board.node = { part: 0, node: 2 };
		await board.addPoint();
		expect(board.parts[0].nodes.map((n) => n.at)).toEqual([
			[0, 0],
			[100, 0],
			[100, 50],
			[100, 100]
		]);
		await board.smooth(true);
		expect(board.nodeAt?.after).toBeTruthy();
		await board.closeCurve(true);
		expect(host.shapes[0].points![0]).toEqual([1]);
		for (let i = 0; i < 4; i++) {
			board.node ??= { part: 0, node: 0 };
			await board.removePoint();
		}
		expect(host.shapes).toEqual([]);
	});
	it('are made of a line drawn by hand, in one step', async () => {
		const points = Array.from({ length: 60 }, (_, i) => [i * 4, Math.sin(i / 8) * 40 + 40]);
		const pen = shapeFrom({
			...{ id: 'pen', kind: 'pen', sortKey: 'a0', points },
			...{ box: { x: 10, y: 10, w: 236, h: 80 }, style: { stroke: 'blue' } }
		});
		const { board, host } = open(pen);
		board.selection.add('pen');
		await board.editPoints();
		expect(host.shapes).toHaveLength(1);
		expect(host.shapes[0]).toMatchObject({ kind: 'path', style: { stroke: 'blue' } });
		expect(board.curve?.id).toBe(host.shapes[0].id);
		expect(board.parts[0].nodes.length).toBeLessThan(25);
		expect(host.shapes[0].box.x).toBeCloseTo(10, 0);
		await board.history.undo();
		expect(host.shapes).toEqual([pen]);
	});
});

describe('an SVG file', () => {
	it('becomes a drawing on white paper, its pictures with the note', async () => {
		const host = new TestHost();
		const made = await drawingOfFile(
			file('<script/><rect width="9" height="9" filter="url(#f)"/><filter id="f"/><circle r="9"/>'),
			host
		);
		expect(made?.name).toBe('Shed plan');
		const shapes = treeOf(made!.made).shown;
		expect(shapes.map((s) => [s.kind, s.imageId])).toEqual([
			['rect', null],
			['image', 'pic0'],
			['ellipse', null]
		]);
		expect(shapes[0]).toMatchObject({
			box: { w: 400, h: 300 },
			style: { name: 'Paper', locked: true, fill: '#ffffff' }
		});
		expect(noticeWords(made!.notice)).toBe(
			'A script was taken out. The shapes are all here. A part with effects stays as it looks. You can move it, but not edit it.'
		);
		expect(removedFrom(made!.notice.removed)).toHaveLength(1);
		const own = await drawingOfFile(file('<rect width="400" height="300" fill="#eee"/>'), host);
		expect(own?.made).toHaveLength(1);
		expect(own?.made[0].style).toMatchObject({ name: 'Paper', locked: true, fill: '#eeeeee' });
	});
	it('goes into a drawing as one group, and out with one undo', async () => {
		const there = path();
		const { board, host } = open(there);
		const got = await groupOfFile(
			file('<rect width="9" height="9"/><circle r="9"/>'),
			host,
			[500, 500]
		);
		expect(await board.insert(got!.made, 'Put in')).toBeTruthy();
		expect(board.title).toBe('Group: Shed plan');
		expect(treeOf(host.shapes).shown.map((s) => s.kind)).toEqual(['path', 'rect', 'ellipse']);
		expect(host.shapes.find((s) => s.kind === 'rect')!.box).toMatchObject({ x: 300, y: 350 });
		await board.history.undo();
		expect(host.shapes).toEqual([there]);
	});
	it('that can not be read, has nothing in it, or whose pictures can not be kept changes nothing', async () => {
		const host = new TestHost();
		expect(await drawingOfFile(new File(['hello'], 'a.svg'), host)).toBeNull();
		expect(await drawingOfFile(file('<script/>'), host)).toBeNull();
		expect(host.failed).toHaveLength(2);
		host.addPictures = async () => null;
		expect(
			await drawingOfFile(
				file('<rect width="9" height="9" filter="url(#f)"/><filter id="f"/>'),
				host
			)
		).toBeNull();
	});
	it('that takes too long is let go of, and said to be too much', async () => {
		vi.useFakeTimers();
		try {
			for (const does of ['hangs', 'breaks'] as const) {
				const host = new TestHost();
				workers.start = inPage(does);
				const opening = drawingOfFile(file('<circle r="9"/>'), host);
				await vi.advanceTimersByTimeAsync(TIME);
				expect(await opening).toBeNull();
				expect(host.failed).toEqual(['There is too much in this SVG to open it here.']);
				expect(ended.at(-1)).toBe(does);
			}
		} finally {
			vi.useRealTimers();
		}
	});
	it('that is a picture in a drawing is left out when it takes too long, and all soon are', async () => {
		const cleaner = new PictureCleaner();
		expect(await cleaner.clean(file('<circle r="9" onclick="x()"/>'))).toContain('<circle r="9"/>');
		expect(await cleaner.clean(new File(['hello'], 'a.svg'))).toBeNull();
		cleaner.close();
		expect(ended).toHaveLength(1);
		vi.useFakeTimers();
		try {
			workers.start = inPage('hangs');
			const slow = new PictureCleaner();
			const first = slow.clean(file(''));
			await vi.advanceTimersByTimeAsync(TIME);
			expect(await first).toBeNull();
			const second = slow.clean(file(''));
			await vi.advanceTimersByTimeAsync(TIME);
			expect(await second).toBeNull();
			// No more time is given: it is not even tried.
			const count = ended.length;
			expect(await slow.clean(file(''))).toBeNull();
			expect(ended).toHaveLength(count);
		} finally {
			vi.useRealTimers();
		}
	});
	it('is saved with plain colors, and says which pictures it could not have', async () => {
		const image = path({ kind: 'image', points: null, imageId: 'gone' });
		const { host } = open(path({ id: 'q', style: { stroke: 'blue' } }), image);
		host.filePaint = async (_, use) =>
			use({ ...plainPaint, color: () => 'oklch(1 0 0)', image: () => null }, 'oklch(1 0 0)');
		const { svg, missing } = await svgOf(host, true);
		expect(missing).toBe(1);
		expect(svg).toContain('#ffffff');
		expect(svg).not.toContain('oklch');
		expect(readXml(svg).root.name).toBe('svg');
	});
});
