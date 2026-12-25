<script lang="ts">
	// The canvas: shapes drawn, picked, moved, sized and turned with the pointer, one gesture at
	// a time, each a step of the history as it ends. Two fingers move and zoom it. Each shape is
	// a stop of its own for the keyboard.
	import { onMount, tick, untrack } from 'svelte';
	import { inShape, lineThrough, pulled, reshaped, stretches, withTurn } from './arrange';
	import type { Board } from './board.svelte';
	import {
		alignTo,
		anchor,
		boundsOf,
		boxBetween,
		center,
		contains,
		endsOf,
		extentOf,
		nearestSide,
		overlaps,
		snapTo,
		turned,
		union
	} from './geometry';
	import { changed } from './history.svelte';
	import {
		GRID,
		isJoin,
		isLine,
		joinable,
		MAX_POINTS,
		MAX_TEXT,
		SIDES,
		SNAP_REACH,
		takesWords,
		textSize,
		type Box,
		type Point,
		type Shape,
		type ShapeKind,
		type ShapeStyle
	} from './model';
	import { textRoom } from './outlines';
	import { shapeSvg } from './paint';
	import { heightFor, lineHeight } from './text';
	import {
		curveThrough,
		moveHandle,
		moveNode,
		nearest,
		nodeName,
		type NodeAt,
		type PathPart
	} from './path';
	import { groupsAround, type Item } from './tree';
	import { count } from './words';

	interface Props {
		board: Board;
		name: string;
		/** Asks for a picture and puts it in at a point. */
		onpicture: (at: Point) => void;
		ondropfiles?: (files: File[], at: Point) => void;
	}
	let { board, name, onpicture, ondropfiles }: Props = $props();
	const { host, readonly } = untrack(() => board);
	const uid = $props.id();

	let stage = $state<HTMLDivElement>();
	/** The canvas: the drawing's pixels, moved and zoomed. */
	let view = $state({ x: 0, y: 0, zoom: 1 });
	export const zoom = () => view.zoom;
	export const focus = () => stage?.focus();

	export function fit() {
		if (!stage) return;
		const r = stage.getBoundingClientRect();
		const b = boundsOf(board.tree.shown, 48, board.byId);
		const zoom = Math.max(0.05, Math.min(1.5, r.width / b.w, r.height / b.h));
		view = {
			zoom,
			x: (r.width - b.w * zoom) / 2 - b.x * zoom,
			y: (r.height - b.h * zoom) / 2 - b.y * zoom
		};
	}
	export function zoomBy(f: number, at?: Point) {
		if (!stage) return;
		const r = stage.getBoundingClientRect();
		const [sx, sy] = at ?? [r.width / 2, r.height / 2];
		const zoom = Math.max(0.05, Math.min(8, view.zoom * f));
		const k = zoom / view.zoom;
		view = { zoom, x: sx - (sx - view.x) * k, y: sy - (sy - view.y) * k };
		host.announce(`Zoom ${Math.round(zoom * 100)} percent`);
	}
	/** The middle of what is in sight. */
	export function middle(): Point {
		const r = stage!.getBoundingClientRect();
		return [(r.width / 2 - view.x) / view.zoom, (r.height / 2 - view.y) / view.zoom];
	}
	onMount(() => void tick().then(fit));

	// What each shape draws as, kept while neither it nor what it joins has changed.
	const drawn = $derived.by(() => {
		const { paint } = board;

		const kept = new WeakMap<Shape, { svg: string; from?: Shape; to?: Shape }>();
		return (s: Shape) => {
			const [from, to] = [s.fromId, s.toId].map((id) => (id ? board.byId.get(id) : undefined));
			const last = kept.get(s);
			if (last && last.from === from && last.to === to) return last.svg;
			const svg = shapeSvg(s, board.byId, paint, true);
			kept.set(s, { svg, from, to });
			return svg;
		};
	});
	/** Puts markup in a group. It is all ours: paint.ts writes it from what it has checked. */
	function markup(el: SVGGElement, html: string) {
		let last = html;
		el.innerHTML = html;
		return {
			update(next: string) {
				if (next !== last) el.innerHTML = last = next;
			}
		};
	}

	/** Where the pointer is, in the drawing's pixels. */
	function at(e: { clientX: number; clientY: number }): Point {
		const r = stage!.getBoundingClientRect();
		return [(e.clientX - r.left - view.x) / view.zoom, (e.clientY - r.top - view.y) / view.zoom];
	}
	/**
	 * The shape under the pointer. The canvas holds the pointer while a
	 * gesture lasts, so the event's own target is the canvas.
	 */
	const shapeUnder = (e: { clientX: number; clientY: number }) =>
		document.elementFromPoint(e.clientX, e.clientY)?.closest<SVGElement>('[data-leaf]')?.dataset
			.leaf;
	const isFree = (id: string | undefined): id is string =>
		!!id && !!board.tree.items.get(id) && !board.tree.items.get(id)!.locked;

	/** The topmost shape a line may join under a point. */
	function joinableAt(p: Point, except?: string): Shape | undefined {
		const reach = 8 / view.zoom;
		for (const s of [...board.tree.shown].reverse()) {
			if (s.id === except || !joinable(s.kind)) continue;
			const b = s.box;
			const q = turned(p, center(b), -(s.style.turn ?? 0));
			if (contains({ x: b.x - reach, y: b.y - reach, w: b.w + reach * 2, h: b.h + reach * 2 }, q))
				return s;
		}
		return undefined;
	}

	type Gesture =
		| { type: 'move'; start: Point; origin: Shape[]; box: Box; others: Box[]; moved: boolean }
		| { type: 'resize'; handle: string; origin: Shape[]; box: Box; turn: number; start: Point }
		| {
				type: 'turn';
				origin: Shape[];
				box: Box;
				about: Point;
				from: number;
				turn: number;
				to: number;
		  }
		| { type: 'end'; which: 'a' | 'b'; origin: Shape }
		| { type: 'node'; at: NodeAt; end: string; origin: Shape; parts: PathPart[]; start: Point }
		| { type: 'create'; kind: ShapeKind; start: Point }
		| { type: 'line'; kind: ShapeKind; start: Point; from: Shape | undefined }
		| { type: 'pen'; points: Point[] }
		| { type: 'marquee'; start: Point; base: string[] }
		| { type: 'pan'; start: Point; origin: { x: number; y: number }; picks?: string }
		| { type: 'pinch' };
	let gesture: Gesture | null = null;
	let marquee = $state<Box | null>(null);
	let guides = $state<{ x?: number; y?: number }[]>([]);
	let hover = $state<string | null>(null);
	/** Whether something is being moved, sized or turned: its handles wait. */
	let busy = $state(false);
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: read only as a pointer moves
	const fingers = new Map<number, Point>();

	/** Ends a gesture as if it had never begun. */
	function drop() {
		gesture = null;
		board.show(null);
		board.adding = null;
		marquee = hover = null;
		guides = [];
		busy = false;
	}

	/** A box moved by a step, snapped to the grid and lined up with the other shapes. */
	function snapBox(b: Box, freely: boolean, others: Box[]): Box {
		if (freely || !host.snap) {
			guides = [];
			return b;
		}
		const g = { ...b, x: snapTo(b.x), y: snapTo(b.y) };
		const a = alignTo(g, others, SNAP_REACH / view.zoom);
		guides = a.guides;
		return { ...g, x: g.x + a.dx, y: g.y + a.dy };
	}
	const pan = (e: PointerEvent, picks?: string): Gesture => ({
		type: 'pan',
		start: [e.clientX, e.clientY],
		origin: { x: view.x, y: view.y },
		picks
	});

	function onpointerdown(e: PointerEvent) {
		if (!stage || editing) return;
		if (e.pointerType === 'touch') {
			fingers.set(e.pointerId, [e.clientX, e.clientY]);
			if (fingers.size === 2) {
				drop();
				gesture = { type: 'pinch' };
				return;
			}
			if (fingers.size > 2) return;
		}
		const p = at(e);
		if (e.button === 1 || (e.button === 0 && (spaceDown || readonly))) {
			gesture = pan(e);
			stage.setPointerCapture(e.pointerId);
			return;
		}
		if (e.button !== 0) return;
		stage.setPointerCapture(e.pointerId);
		const target = e.target as Element;
		const handle = target.closest<SVGElement>('[data-handle]')?.dataset.handle;
		if (handle && board.box) {
			busy = true;
			gesture = grabbed(handle, p);
			return;
		}
		const leaf = target.closest<SVGElement>('[data-leaf]')?.dataset.leaf;
		const { tool } = board;
		if (tool === 'select') {
			if (isFree(leaf)) {
				const id = board.target(leaf);
				if (board.inside && !groupsAround(board.tree, leaf).includes(board.inside))
					board.enter(null);
				if (e.shiftKey || !board.selection.has(id)) board.pick(id, e.shiftKey);
				startMove(p);
			} else if (e.pointerType === 'touch') {
				// A finger on the canvas moves it, and a tap picks nothing.
				gesture = pan(e, '');
			} else {
				if (!e.shiftKey) board.clear();
				if (board.inside && !e.shiftKey) board.enter(null);
				gesture = { type: 'marquee', start: p, base: [...board.selection] };
			}
			return;
		}
		if (tool === 'points') {
			const node = target.closest<SVGElement>('[data-node]');
			if (node && board.curve) {
				const [part, i] = node.dataset.node!.split(',').map(Number);
				board.node = { part, node: i };
				gesture = {
					...{ type: 'node', at: board.node, end: node.dataset.end ?? '' },
					...{ origin: board.curve, parts: board.parts, start: inShape(board.curve, p) }
				};
				return;
			}
			board.node = null;
			if (!isFree(leaf)) gesture = pan(e);
			else if (leaf !== board.single?.id) {
				board.pick(leaf);
				void board.editPoints();
			}
			return;
		}
		if (tool === 'path') return addToCurve(p, e.altKey);
		if (tool === 'arrow' || tool === 'line')
			gesture = { type: 'line', kind: tool, start: p, from: joinableAt(p) };
		else if (tool === 'pen') gesture = { type: 'pen', points: [p] };
		else if (tool === 'image') onpicture(p);
		else
			gesture = { type: 'create', kind: tool, start: host.snap ? [snapTo(p[0]), snapTo(p[1])] : p };
	}

	function startMove(p: Point) {
		const origin = board.moveBy(0, 0);

		const mine = new Set(origin.map((s) => s.id));
		const boxes = origin.filter((s) => !isLine(s.kind));
		const box = union((boxes.length ? boxes : origin).map((s) => extentOf(s, board.byId)));
		if (!box) return;
		gesture = {
			type: 'move',
			start: p,
			origin,
			box,
			moved: false,
			others: board.tree.shown
				.filter((s) => !mine.has(s.id) && !isLine(s.kind))
				.map((s) => extentOf(s, board.byId))
		};
	}

	function grabbed(handle: string, p: Point): Gesture {
		const box = board.box!;
		const origin = board.leaves;
		if (handle === 'a' || handle === 'b') return { type: 'end', which: handle, origin: origin[0] };
		const turn = board.turn;
		if (handle === 'turn') {
			const about = center(box);
			return { type: 'turn', origin, box, about, from: angle(about, p), turn, to: turn };
		}
		return { type: 'resize', handle, origin, box, turn: board.single ? turn : 0, start: p };
	}
	const angle = (about: Point, p: Point) =>
		(Math.atan2(p[1] - about[1], p[0] - about[0]) * 180) / Math.PI;

	function onpointermove(e: PointerEvent) {
		if (fingers.has(e.pointerId)) {
			const was = [...fingers.values()];
			fingers.set(e.pointerId, [e.clientX, e.clientY]);
			if (gesture?.type === 'pinch') {
				if (fingers.size === 2) pinched(was, [...fingers.values()]);
				return;
			}
		}
		const p = at(e);
		const g = gesture;
		if (!g) {
			if (curve.length) showCurve(at(e));
			if (board.tool === 'arrow' || board.tool === 'line') hover = joinableAt(p)?.id ?? null;
			return;
		}
		switch (g.type) {
			case 'pan':
				view = {
					...view,
					x: g.origin.x + e.clientX - g.start[0],
					y: g.origin.y + e.clientY - g.start[1]
				};
				if (Math.hypot(e.clientX - g.start[0], e.clientY - g.start[1]) > 6) g.picks = undefined;
				return;
			case 'move': {
				const dx = p[0] - g.start[0];
				const dy = p[1] - g.start[1];
				const slack = e.pointerType === 'touch' ? 8 : 3;
				if (!g.moved && Math.hypot(dx, dy) * view.zoom < slack) return;
				g.moved = busy = true;
				const to = snapBox({ ...g.box, x: g.box.x + dx, y: g.box.y + dy }, e.altKey, g.others);
				board.show(board.moveBy(to.x - g.box.x, to.y - g.box.y, g.origin));
				return;
			}
			case 'resize': {
				const snap = host.snap && !e.altKey ? (n: number) => snapTo(n) : undefined;
				const to = pulled(g.box, g.turn, g.handle, [p[0] - g.start[0], p[1] - g.start[1]], {
					keep: e.shiftKey || (!board.single && !stretches(g.origin)),
					least: board.single?.kind === 'path' ? 1 : 16,
					...(snap && { snap })
				});
				board.show(board.resized(g.box, to, g.origin, false));
				return;
			}
			case 'turn': {
				let to = g.turn + angle(g.about, p) - g.from;
				if (e.shiftKey) to = Math.round(to / 15) * 15;
				// It stops at the quarters on its way, unless it is to go freely.
				else if (!e.altKey && Math.abs(to - Math.round(to / 45) * 45) < 3)
					to = Math.round(to / 45) * 45;
				g.to = to;
				board.show(
					board.single ? g.origin.map((s) => withTurn(s, to)) : board.turnedTo(to, g.origin, g.box)
				);
				return;
			}
			case 'end': {
				const ends = endsOf(g.origin, board.byId);
				hover = joinableAt(p)?.id ?? null;
				const [a, b] = [g.which === 'a' ? p : ends.a, g.which === 'b' ? p : ends.b];
				const { fromId, toId } = g.origin;
				board.show([
					lineThrough(
						g.origin,
						a,
						b,
						g.which === 'a' ? null : fromId,
						g.which === 'b' ? null : toId
					)
				]);
				return;
			}
			case 'node': {
				const q: Point = host.snap && !e.altKey ? [snapTo(p[0]), snapTo(p[1])] : p;
				const to = inShape(g.origin, q);
				const n = g.parts[g.at.part].nodes[g.at.node];
				const parts =
					g.end === 'before' || g.end === 'after'
						? moveHandle(g.parts, g.at, g.end, inShape(g.origin, p), e.altKey)
						: moveNode(g.parts, g.at, [to[0] - n.at[0], to[1] - n.at[1]]);
				if (board.draft || Math.hypot(to[0] - g.start[0], to[1] - g.start[1]) * view.zoom > 2)
					board.show([reshaped(g.origin, parts)]);
				return;
			}
			case 'create': {
				const q: Point = host.snap && !e.altKey ? [snapTo(p[0]), snapTo(p[1])] : p;
				board.adding = adding(g.kind, boxBetween(g.start, q));
				return;
			}
			case 'line': {
				hover = joinableAt(p, g.from?.id)?.id ?? null;
				const start = g.from ? center(g.from.box) : g.start;
				board.adding = lineThrough(
					adding(g.kind, { x: 0, y: 0, w: 0, h: 0 }),
					start,
					p,
					g.from?.id ?? null,
					null
				);
				return;
			}
			case 'pen': {
				const last = g.points.at(-1)!;
				const far = Math.hypot(p[0] - last[0], p[1] - last[1]) * view.zoom;
				if (far < 2 || g.points.length >= MAX_POINTS) return;
				g.points.push(p);
				const box = union(g.points.map(([x, y]) => ({ x, y, w: 0, h: 0 })))!;
				board.adding = {
					...adding('pen', box),
					points: g.points.map((q) => [q[0] - box.x, q[1] - box.y])
				};
				return;
			}
			case 'marquee': {
				marquee = boxBetween(g.start, p);
				board.clear();
				for (const id of g.base) board.selection.add(id);
				for (const s of board.tree.shown)
					if (isFree(s.id) && overlaps(marquee, extentOf(s, board.byId)))
						board.selection.add(board.target(s.id));
				return;
			}
		}
	}
	/** The shape being drawn, the same one all through a gesture. */
	const adding = (kind: ShapeKind, box: Box): Shape =>
		board.adding?.kind === kind ? { ...board.adding, box } : board.blank(kind, box);

	function pinched(was: Point[], now: Point[]) {
		const r = stage!.getBoundingClientRect();
		const mid = (l: Point[]): Point => [
			(l[0][0] + l[1][0]) / 2 - r.left,
			(l[0][1] + l[1][1]) / 2 - r.top
		];
		const far = (l: Point[]) => Math.hypot(l[0][0] - l[1][0], l[0][1] - l[1][1]) || 1;
		const zoom = Math.max(0.05, Math.min(8, (view.zoom * far(now)) / far(was)));
		const k = zoom / view.zoom;
		const [a, b] = [mid(was), mid(now)];
		view = { zoom, x: b[0] - (a[0] - view.x) * k, y: b[1] - (a[1] - view.y) * k };
	}

	async function onpointerup(e: PointerEvent) {
		fingers.delete(e.pointerId);
		const g = gesture;
		if (g?.type === 'pinch') {
			if (!fingers.size) gesture = null;
			return;
		}
		gesture = null;
		guides = [];
		hover = null;
		busy = false;
		if (!g) return;
		if (e.type === 'pointercancel') return drop();
		const p = at(e);
		switch (g.type) {
			case 'pan':
				if (g.picks === '') {
					board.clear();
					board.enter(null);
				}
				return;
			case 'move': {
				if (g.moved) {
					const n = board.free.length;
					await board.settle(
						`Moved ${n === 1 ? board.label(board.free[0].shape) : count(n, 'shape')}`
					);
				} else if (!e.shiftKey && board.selection.size > 1) {
					const leaf = shapeUnder(e);
					if (isFree(leaf)) board.pick(board.target(leaf));
				}
				return;
			}
			case 'resize': {
				if (!board.draft) return;
				const after = [...board.draft.values()].map((s) =>
					board.single ? { ...s, box: { ...s.box, h: heightFor(s, board.paint.measure) } } : s
				);
				board.show(after);
				await board.settle('Resized');
				return;
			}
			case 'turn': {
				const after = board.draft && [...board.draft.values()];
				if (!after) return;
				// The rows change first, so nothing jumps back in between.
				const saved = board.setTurn(g.to, after);
				board.show(null);
				await saved;
				return;
			}
			case 'node':
				if (board.draft) await board.settle('Moved the point');
				return;
			case 'end':
				return endMoved(g.which, g.origin, p);
			case 'create': {
				const a = board.adding;
				board.adding = null;
				const small = !a || (a.box.w < 12 && a.box.h < 12);
				const shape = small ? board.usual(g.kind, g.start) : a;
				board.tool = 'select';
				if ((await board.make([shape])) && (g.kind === 'text' || g.kind === 'sticky'))
					await write(shape.id);
				return;
			}
			case 'line': {
				const a = board.adding;
				board.adding = null;
				const to = joinableAt(p, g.from?.id);
				if (!a || (!to && Math.hypot(p[0] - g.start[0], p[1] - g.start[1]) * view.zoom < 8)) return;
				const ends = endsOf(a, board.byId);
				const line = lineThrough(
					a,
					g.from ? ends.a : g.start,
					to ? center(to.box) : p,
					g.from?.id ?? null,
					to?.id ?? null
				);
				board.tool = 'select';
				await board.make([{ ...line, style: to ? { toSide: nearestSide(to, p) } : {} }]);
				return;
			}
			case 'pen': {
				const a = board.adding;
				board.adding = null;
				if (a && (a.points?.length ?? 0) > 1) await board.make([a]);
				return;
			}
			case 'marquee':
				marquee = null;
				if (board.selection.size) host.announce(`${count(board.selection.size, 'shape')} picked`);
				return;
		}
	}

	// A curve, drawn a point at a time: click for each, then Enter, a double click, or a click on
	// the first, which closes it.
	let curve = $state.raw<Point[]>([]);
	const drawnCurve = (points: Point[], closed: boolean) =>
		reshaped(adding('path', { x: 0, y: 0, w: 0, h: 0 }), [curveThrough(points, closed)]);
	const isNear = (a: Point, b: Point, by: number) =>
		Math.hypot(a[0] - b[0], a[1] - b[1]) * view.zoom < by;
	function addToCurve(p: Point, freely: boolean) {
		const q: Point = host.snap && !freely ? [snapTo(p[0]), snapTo(p[1])] : p;
		if (curve.length > 2 && isNear(p, curve[0], 10)) return endCurve(true);
		if (curve.length && isNear(q, curve.at(-1)!, 3)) return;
		if (curve.length >= MAX_POINTS / 2) return;
		curve = [...curve, q];
		showCurve(q);
	}
	function showCurve(p: Point) {
		const points = isNear(p, curve.at(-1)!, 3) ? curve : [...curve, p];
		board.adding = points.length > 1 ? drawnCurve(points, false) : null;
	}
	function endCurve(closed: boolean) {
		const points = curve;
		const made = points.length > 1 ? drawnCurve(points, closed) : null;
		curve = [];
		board.adding = null;
		if (!made) return;
		board.tool = 'select';
		void board.make([made]);
	}
	$effect(() => {
		if (board.tool === 'path') return;
		untrack(() => {
			if (curve.length) board.adding = null;
			curve = [];
		});
	});
	/** The keys while a curve is drawn. Whether one was for it. */
	export function curveKey(key: string): boolean {
		if (!curve.length) return false;
		if (key === 'Enter') endCurve(false);
		else if (key === 'Backspace' || key === 'Delete') {
			curve = curve.slice(0, -1);
			board.adding = curve.length > 1 ? drawnCurve(curve, false) : null;
		} else if (key === 'Escape') {
			curve = [];
			board.adding = null;
		} else return false;
		return true;
	}

	/** The points of the curve that is edited, where they are to be seen. */
	const nodes = $derived.by(() => {
		const s = board.curve;
		if (!s) return [];
		return board.parts.flatMap((part, i) =>
			part.nodes.map((n, j) => ({
				at: inShape(s, n.at, true),
				node: { part: i, node: j },
				id: `${i},${j}`,
				name: nodeName(board.parts, { part: i, node: j })
			}))
		);
	});
	const handles = $derived.by(() => {
		const [s, n] = [board.curve, board.nodeAt];
		if (!s || !n) return [];
		return (['before', 'after'] as const).flatMap((end) =>
			n[end] ? [{ end, from: inShape(s, n.at, true), at: inShape(s, n[end], true) }] : []
		);
	});
	async function nodeKeys(e: KeyboardEvent, end?: 'before' | 'after') {
		const by = e.shiftKey ? 1 : GRID;
		const [dx, dy] =
			{ ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[e.key] ??
			[];
		if (e.ctrlKey || e.metaKey) return;
		if (dx !== undefined && board.node && board.curve && board.nodeAt) {
			const s = board.curve;
			const from = board.nodeAt[end ?? 'after'] ?? board.nodeAt.at;
			const at = inShape(s, end ? from : board.nodeAt.at, true);
			const to = inShape(s, [at[0] + dx, at[1] + dy]);
			e.preventDefault();
			e.stopPropagation();
			if (end)
				await board.reshape(
					moveHandle(board.parts, board.node, end, to, e.altKey),
					'Moved the handle'
				);
			else await board.movePoint(to[0] - board.nodeAt.at[0], to[1] - board.nodeAt.at[1]);
		} else if (!end && (e.key === 'Delete' || e.key === 'Backspace')) {
			e.preventDefault();
			e.stopPropagation();
			await board.removePoint();
			await tick();
			if (board.node) focusNode(board.node);
			else stage?.focus();
		} else if (!end && e.key === 'Enter') {
			e.preventDefault();
			e.stopPropagation();
			await board.smooth(!(board.nodeAt?.before || board.nodeAt?.after));
		}
	}
	const focusNode = (n: NodeAt) =>
		stage?.querySelector<SVGElement>(`[data-node="${n.part},${n.node}"]`)?.focus();

	async function endMoved(which: 'a' | 'b', origin: Shape, p: Point) {
		const s = board.draft?.get(origin.id);
		if (!s) return;
		const join = joinableAt(p, (which === 'a' ? s.toId : s.fromId) ?? undefined);
		const ends = endsOf(s, board.byId);
		const style: ShapeStyle = { ...s.style };
		const side = which === 'a' ? 'fromSide' : 'toSide';
		if (join) style[side] = nearestSide(join, p);
		else delete style[side];
		const [fromId, toId] =
			which === 'a' ? [join?.id ?? null, s.toId] : [s.fromId, join?.id ?? null];
		const next = { ...lineThrough(s, ends.a, ends.b, fromId, toId), style };
		board.show([next]);
		await board.settle(`Moved the end of ${board.label(next)}`);
	}

	function onwheel(e: WheelEvent) {
		e.preventDefault();
		if (e.ctrlKey || e.metaKey) {
			const r = stage!.getBoundingClientRect();
			zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, [e.clientX - r.left, e.clientY - r.top]);
		} else view = { ...view, x: view.x - e.deltaX, y: view.y - e.deltaY };
	}
	/** Listened to by hand: a listener in markup may not stop the page from zooming. */
	function wheels(el: HTMLElement) {
		el.addEventListener('wheel', onwheel, { passive: false });
		return () => el.removeEventListener('wheel', onwheel);
	}

	async function ondblclick(e: MouseEvent) {
		if (readonly) return;
		if (board.tool === 'path') return endCurve(false);
		const leaf = shapeUnder(e);
		if (board.tool === 'points') {
			const s = board.curve;
			const near = s && leaf === s.id ? nearest(board.parts, inShape(s, at(e))) : null;
			if (near) await board.addPoint(near, near.t);
			return;
		}
		if (isFree(leaf)) await openShape(leaf);
	}
	/** Goes into what a shape is in, a group at a time, and at last into its words. */
	async function openShape(leaf: string) {
		const id = board.target(leaf);
		if (id === leaf) {
			const kind = board.byId.get(leaf)?.kind;
			if (kind !== 'path' && kind !== 'pen') return write(leaf);
			board.pick(leaf);
			return board.editPoints();
		}
		board.enter(id);
		board.pick(board.target(leaf));
	}

	// Words in a shape: a field over it while they are written.
	let editing = $state<{
		id: string;
		value: string;
		was: Shape;
		/** The words as they were saved last from here. */
		saved: string;
	} | null>(null);
	let field = $state<HTMLTextAreaElement>();
	let typing: (() => void) | undefined;
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	/** How long what is typed waits before it is saved, at most, in milliseconds. */
	const SAVE_EVERY = 500;

	export async function write(id: string) {
		await tick();
		const s = board.byId.get(id);
		if (!s || readonly || !takesWords(s.kind)) return;
		editing = { id, value: s.text, was: s, saved: s.text };
		typing = host.typing(stopWriting);
		await tick();
		field?.focus();
		field?.select();
	}
	/** Saves the words as they stand, and says what the shape was and is with them. */
	function saveWords(): { was: Shape; now: Shape } | null {
		clearTimeout(saveTimer);
		saveTimer = undefined;
		const e = editing;
		const s = e && board.byId.get(e.id);
		if (!s) return null;
		const text = e.value.slice(0, MAX_TEXT);
		const was = { ...s, text: e.was.text, box: { ...s.box, h: e.was.box.h } };
		const now = { ...s, text };
		now.box = {
			...s.box,
			h: text === was.text ? was.box.h : heightFor(now, board.paint.measure)
		};
		// Whatever someone else put in the shape's words meanwhile is not in these.
		board.history.keep(changed({ ...s, text: e.saved }, now));
		e.saved = text;
		return { was, now };
	}
	export function stopWriting() {
		if (!editing) return;
		const saved = saveWords();
		const { id, value, was } = editing;
		editing = null;
		typing?.();
		typing = undefined;
		// Someone else deleted the shape: what was being typed in it is kept elsewhere.
		if (!saved && value.trim() && value !== was.text) host.lost(value);
		void tick().then(() => focusOn(id));
		const step = saved && changed(saved.was, saved.now);
		if (!step) return;
		board.history.note([step]);
		host.announce(`Changed the words of ${board.label(saved.now)}`);
	}
	$effect(() => {
		if (editing && !board.byId.has(editing.id)) stopWriting();
	});
	const editBox = $derived.by(() => {
		const s = editing && board.byId.get(editing.id);
		if (!s) return null;
		let room = textRoom(s);
		if (isLine(s.kind)) {
			const { a, b } = endsOf(s, board.byId);
			room = { x: (a[0] + b[0]) / 2 - 100, y: (a[1] + b[1]) / 2 - 20, w: 200, h: 40 };
		}
		const size = textSize(s);
		return {
			left: view.x + room.x * view.zoom,
			top: view.y + room.y * view.zoom,
			width: room.w * view.zoom,
			height: Math.max(room.h, lineHeight(size) * 2) * view.zoom,
			size: size * view.zoom,
			style: s.style
		};
	});

	export function focusOn(id: string) {
		stage?.querySelector<SVGElement>(`[data-shape="${CSS.escape(id)}"]`)?.focus();
	}
	function onfocusShape(id: string) {
		if (gesture || readonly || board.selection.has(id)) return;
		board.pick(id);
	}

	let spaceDown = false;
	export function space(down: boolean) {
		spaceDown = down;
	}

	// The handles of what is picked.
	const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
	function handleAt(b: Box, h: string): Point {
		const x = h.includes('w') ? b.x : h.includes('e') ? b.x + b.w : b.x + b.w / 2;
		const y = h.includes('n') ? b.y : h.includes('s') ? b.y + b.h : b.y + b.h / 2;
		return [x, y];
	}
	const lineEnds = $derived(
		board.single && isJoin(board.single.kind) ? endsOf(board.single, board.byId) : null
	);
	const hoverShape = $derived(hover ? board.byId.get(hover) : undefined);
	/** The box is turned with one shape; around several it is upright. */
	const boxTurn = $derived(board.single ? board.turn : 0);
	const hasFrame = $derived(board.tool === 'select' && !readonly && !!board.box && !editing);
	/** Each outline of several that are picked, so it is seen which. */
	const outlines = $derived(
		board.free.length > 1
			? board.leaves
					.filter((s) => !isJoin(s.kind))
					.slice(0, 200)
					.map((s) => ({ box: s.box, turn: s.style.turn ?? 0 }))
			: []
	);
	const turnAt = (b: Box) => `rotate(${boxTurn} ${b.x + b.w / 2} ${b.y + b.h / 2})`;
	/** Which way the mouse pointer points on a handle of a shape that is turned. */
	function cursorOf(h: string): string {
		const ways = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'];
		const at = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'].indexOf(h) + Math.round(boxTurn / 45);
		return ways[((at % 4) + 4) % 4];
	}

	/** The groups that are open, one in the other. */
	const groupsOpen = $derived(
		new Set(board.inside ? [board.inside, ...groupsAround(board.tree, board.inside)] : [])
	);
	/** Whether a shape is picked by itself, being in no group that is closed. */
	function reachable(id: string): boolean {
		const into = board.tree.parents.get(id) ?? null;
		return !into || !board.tree.items.has(into) || groupsOpen.has(into);
	}

	let isOver = $state(false);
	const hasFiles = (e: DragEvent) => !!ondropfiles && !!e.dataTransfer?.types.includes('Files');
</script>

{#snippet node(item: Item)}
	{@const s = board.byId.get(item.shape.id) ?? item.shape}
	{#if item.hidden}
		<!-- not to be seen -->
	{:else if s.kind === 'group'}
		{@const isOpen = groupsOpen.has(s.id)}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<g
			class="shape"
			data-shape={s.id}
			tabindex={isOpen || readonly || item.locked || !reachable(s.id) ? undefined : 0}
			role={readonly || isOpen ? 'group' : reachable(s.id) ? 'button' : undefined}
			aria-pressed={readonly || isOpen || !reachable(s.id) ? undefined : board.selection.has(s.id)}
			aria-label={readonly || isOpen || reachable(s.id) ? board.label(s) : undefined}
			opacity={s.style.opacity}
			onfocus={(e) => e.target === e.currentTarget && onfocusShape(s.id)}
		>
			{#each item.items as i (i.shape.id)}{@render node(i)}{/each}
		</g>
	{:else}
		{@const stop = !readonly && !item.locked && reachable(s.id)}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<g
			class="shape"
			class:locked={item.locked}
			data-shape={s.id}
			data-leaf={s.id}
			tabindex={stop ? 0 : undefined}
			role={readonly || item.locked ? 'img' : stop ? 'button' : undefined}
			aria-pressed={stop ? board.selection.has(s.id) : undefined}
			aria-label={stop || readonly || item.locked ? board.label(s) : undefined}
			onfocus={() => stop && onfocusShape(s.id)}
			use:markup={drawn(s)}
		></g>
	{/if}
{/snippet}

<!-- The canvas: a focusable surface the keys work on, with each shape a stop of its own. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	class="stage"
	class:drawing-tool={board.tool !== 'select' && board.tool !== 'points'}
	class:panning={readonly}
	class:over={isOver}
	bind:this={stage}
	tabindex="0"
	role="application"
	aria-label={readonly
		? `${name || 'Drawing'}, ${count(board.tree.shown.length, 'shape')}`
		: 'Canvas. Tab moves between shapes; arrow keys move them.'}
	{onpointerdown}
	{onpointermove}
	{onpointerup}
	onpointercancel={onpointerup}
	{ondblclick}
	ondragover={(e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		isOver = true;
	}}
	ondragleave={() => (isOver = false)}
	ondrop={(e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		isOver = false;
		ondropfiles?.([...e.dataTransfer!.files], at(e));
	}}
	{@attach wheels}
>
	<svg class="canvas">
		<defs>
			<pattern id="{uid}-dots" width={GRID * 2} height={GRID * 2} patternUnits="userSpaceOnUse">
				<circle cx="1" cy="1" r={Math.min(1, 1 / view.zoom)} fill={host.color('border-strong')} />
			</pattern>
		</defs>
		<g transform="translate({view.x} {view.y}) scale({view.zoom})">
			{#if host.grid && !readonly && view.zoom > 0.3}
				<rect
					x="-100000"
					y="-100000"
					width="200000"
					height="200000"
					fill="url(#{uid}-dots)"
					aria-hidden="true"
				/>
			{/if}
			{#each board.tree.layers as l (l.shape?.id ?? '')}
				{#if !l.hidden}
					<g opacity={l.shape?.style.opacity}>
						{#each l.items as i (i.shape.id)}{@render node(i)}{/each}
					</g>
				{/if}
			{/each}
			{#if board.adding}
				<g use:markup={drawn(board.adding)}></g>
			{/if}
			<g class="tools" aria-hidden="true">
				{#if hoverShape}
					<g transform="rotate({hoverShape.style.turn ?? 0} {center(hoverShape.box).join(' ')})">
						{#each SIDES as side (side)}
							{@const pt = anchor(hoverShape.box, side)}
							<circle class="joint" cx={pt[0]} cy={pt[1]} r={5 / view.zoom} />
						{/each}
						<rect
							class="target"
							x={hoverShape.box.x}
							y={hoverShape.box.y}
							width={hoverShape.box.w}
							height={hoverShape.box.h}
							stroke-width={2 / view.zoom}
						/>
					</g>
				{/if}
				{#if hasFrame && board.box}
					{@const b = board.box}
					{#if lineEnds}
						{#each ['a', 'b'] as const as end (end)}
							<circle
								class="handle round"
								data-handle={end}
								cx={lineEnds[end][0]}
								cy={lineEnds[end][1]}
								r={6 / view.zoom}
								stroke-width={1.5 / view.zoom}
							/>
						{/each}
					{:else}
						{#each outlines as o, i (i)}
							{@const c = center(o.box)}
							<rect
								class="outline faint"
								transform={o.turn ? `rotate(${o.turn} ${c[0]} ${c[1]})` : undefined}
								x={o.box.x}
								y={o.box.y}
								width={o.box.w}
								height={o.box.h}
								stroke-width={1 / view.zoom}
							/>
						{/each}
						<g transform={boxTurn ? turnAt(b) : undefined}>
							<rect
								class="outline"
								x={b.x}
								y={b.y}
								width={b.w}
								height={b.h}
								stroke-width={2 / view.zoom}
								stroke-dasharray="{6 / view.zoom} {4 / view.zoom}"
							/>
							{#if !busy}
								<line
									class="outline"
									x1={b.x + b.w / 2}
									x2={b.x + b.w / 2}
									y1={b.y}
									y2={b.y - 27 / view.zoom}
									stroke-width={2 / view.zoom}
								/>
								<circle
									class="handle round"
									data-handle="turn"
									cx={b.x + b.w / 2}
									cy={b.y - 27 / view.zoom}
									r={6 / view.zoom}
									stroke-width={2 / view.zoom}
								/>
								{#each HANDLES as h (h)}
									{@const pt = handleAt(b, h)}
									<rect
										class="handle"
										style:cursor={cursorOf(h)}
										data-handle={h}
										x={pt[0] - 4.5 / view.zoom}
										y={pt[1] - 4.5 / view.zoom}
										width={9 / view.zoom}
										height={9 / view.zoom}
										stroke-width={2 / view.zoom}
									/>
									<!-- As large as a finger needs, and not to be seen. -->
									<rect
										class="grip"
										style:cursor={cursorOf(h)}
										data-handle={h}
										x={pt[0] - 16 / view.zoom}
										y={pt[1] - 16 / view.zoom}
										width={32 / view.zoom}
										height={32 / view.zoom}
									/>
								{/each}
								<circle
									class="grip"
									data-handle="turn"
									cx={b.x + b.w / 2}
									cy={b.y - 32 / view.zoom}
									r={18 / view.zoom}
								/>
							{/if}
						</g>
					{/if}
				{/if}
				{#each curve as p, i (i)}
					<circle
						class="handle"
						cx={p[0]}
						cy={p[1]}
						r={(i ? 3.5 : 5) / view.zoom}
						stroke-width={1.5 / view.zoom}
					/>
				{/each}
				{#each guides as g, i (i)}
					<line
						class="guide"
						x1={g.x ?? -100000}
						x2={g.x ?? 100000}
						y1={g.y ?? -100000}
						y2={g.y ?? 100000}
						stroke-width={1 / view.zoom}
					/>
				{/each}
				{#if marquee}
					<rect
						class="marquee"
						x={marquee.x}
						y={marquee.y}
						width={marquee.w}
						height={marquee.h}
						stroke-width={1 / view.zoom}
					/>
				{/if}
			</g>
			{#if nodes.length}
				<g role="group" aria-label="Points of the curve">
					{#each handles as h (h.end)}
						<line
							class="outline"
							x1={h.from[0]}
							y1={h.from[1]}
							x2={h.at[0]}
							y2={h.at[1]}
							stroke-width={1 / view.zoom}
						/>
					{/each}
					{#each nodes as n (n.id)}
						{@const isOn = board.node?.part === n.node.part && board.node.node === n.node.node}
						<rect
							class="handle point"
							class:on={isOn}
							role="button"
							tabindex="0"
							aria-label={n.name}
							aria-pressed={isOn}
							data-node={n.id}
							x={n.at[0] - 4 / view.zoom}
							y={n.at[1] - 4 / view.zoom}
							width={8 / view.zoom}
							height={8 / view.zoom}
							stroke-width={1.5 / view.zoom}
							onfocus={() => (board.node = n.node)}
							onkeydown={(e) => nodeKeys(e)}
						/>
						<rect
							class="grip"
							data-node={n.id}
							x={n.at[0] - 14 / view.zoom}
							y={n.at[1] - 14 / view.zoom}
							width={28 / view.zoom}
							height={28 / view.zoom}
						/>
					{/each}
					{#each handles as h (h.end)}
						<circle
							class="handle round point"
							role="button"
							tabindex="0"
							aria-label="Handle {h.end === 'before' ? 'before' : 'after'} the point"
							data-node="{board.node!.part},{board.node!.node}"
							data-end={h.end}
							cx={h.at[0]}
							cy={h.at[1]}
							r={4.5 / view.zoom}
							stroke-width={1.5 / view.zoom}
							onkeydown={(e) => nodeKeys(e, h.end)}
						/>
					{/each}
				</g>
			{/if}
		</g>
	</svg>
	{#if editing && editBox}
		<textarea
			class="words"
			bind:this={field}
			bind:value={editing.value}
			aria-label="Words in the shape"
			maxlength={MAX_TEXT}
			style:left="{editBox.left}px"
			style:top="{editBox.top}px"
			style:width="{editBox.width}px"
			style:height="{editBox.height}px"
			style:font-size="{editBox.size}px"
			style:font-weight={editBox.style.bold ? 600 : 400}
			style:font-style={editBox.style.italic ? 'italic' : 'normal'}
			style:font-family={(editBox.style.font && board.paint.fonts?.[editBox.style.font]) ||
				board.paint.font}
			style:text-align={editBox.style.align ?? 'center'}
			oninput={() => (saveTimer ??= setTimeout(saveWords, SAVE_EVERY))}
			onblur={stopWriting}
			onkeydown={(e) => {
				if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
					e.preventDefault();
					if (e.key === 'Escape') e.stopPropagation();
					stopWriting();
				}
			}}></textarea>
	{/if}
	{#if board.tool === 'points' && !board.curve}
		<p class="hint low">Pick a curve or a drawn line to change its points.</p>
	{:else if board.tool === 'path'}
		<p class="hint low">
			{curve.length < 2
				? 'Click for each point of the curve.'
				: 'Double-click or press Enter to finish. Click the first point to close it.'}
		</p>
	{/if}
	{#if !board.tree.all.length && !board.adding && !readonly && board.tool !== 'path'}
		<p class="hint">Choose a shape above, then click or drag on the canvas.</p>
	{/if}
</div>

<style>
	.stage {
		position: relative;
		flex: 1;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
		background: var(--surface-0);
		touch-action: none;
		cursor: default;
		user-select: none;
		-webkit-user-select: none;
	}
	.stage.drawing-tool {
		cursor: crosshair;
	}
	.stage.panning {
		cursor: grab;
	}
	.stage.over {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	.canvas {
		display: block;
		width: 100%;
		height: 100%;
	}
	.shape {
		cursor: move;
		outline: none;
	}
	.shape.locked,
	.panning .shape,
	.drawing-tool .shape {
		cursor: inherit;
	}
	.shape:focus-visible :global(*:not(.hit)) {
		filter: drop-shadow(0 0 2px var(--focus-ring-color));
	}
	.outline {
		fill: none;
		stroke: var(--accent);
		pointer-events: none;
	}
	.outline.faint {
		opacity: 0.6;
	}
	.handle {
		fill: var(--surface-0);
		stroke: var(--accent);
	}
	.handle.round {
		cursor: grab;
	}
	.point {
		cursor: move;
		outline: none;
	}
	.point:focus-visible {
		filter: drop-shadow(0 0 2px var(--focus-ring-color));
	}
	.point.on {
		fill: var(--accent);
	}
	.grip {
		display: none;
		fill: transparent;
	}
	@media (pointer: coarse) {
		.grip {
			display: inline;
		}
	}
	.joint {
		fill: var(--accent);
		pointer-events: none;
	}
	.target {
		fill: none;
		stroke: var(--accent);
		pointer-events: none;
	}
	.guide {
		stroke: var(--chart-series-5);
		pointer-events: none;
	}
	.marquee {
		fill: var(--accent-soft);
		fill-opacity: 0.4;
		stroke: var(--accent);
		pointer-events: none;
	}
	.words {
		position: absolute;
		z-index: 2;
		min-width: 60px;
		padding: 1px;
		border: var(--border-width) solid var(--accent);
		border-radius: var(--radius-sm);
		background: var(--input-bg);
		color: var(--diagram-text);
		line-height: 1.3;
		resize: none;
		user-select: text;
		-webkit-user-select: text;
	}
	.hint {
		position: absolute;
		top: 40%;
		left: 0;
		right: 0;
		text-align: center;
		color: var(--text-muted);
		font-size: var(--text-sm);
		pointer-events: none;
	}
	.hint.low {
		top: auto;
		bottom: var(--space-4);
	}
</style>
