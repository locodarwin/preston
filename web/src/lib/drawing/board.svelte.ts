// The drawing on the canvas: what is picked, what a gesture is changing, and everything that can
// be done to it. The canvas (Stage), the list (Layers) and the panel (Panel) all work through
// this. Each thing done is one step of the history.
/* eslint-disable svelte/prefer-svelte-reactivity -- the plain sets and maps are each made whole and never changed after */
import { SvelteSet } from 'svelte/reactivity';
import {
	alignBy,
	flipped,
	lineThrough,
	moved,
	reshaped,
	scaled,
	sized,
	spaceBy,
	stretches,
	turnedAll,
	withTurn,
	type Alignment
} from './arrange';
import { center, endsOf, extentOf, plainAngle, snapTo, union } from './geometry';
import { changed, History, made, removed, restyled, type Change } from './history.svelte';
import type { DrawingHost, StyleChange } from './host';
import {
	cleanName,
	GRID,
	holds,
	isJoin,
	isLine,
	joinable,
	MAX_POINTS,
	MAX_SHAPES,
	shapeFrom,
	type Box,
	type Point,
	type Shape,
	type ShapeKind,
	type ShapeStyle
} from './model';
import { usualSize } from './outlines';
import * as path from './path';
import type { Paint } from './paint';
import { heightFor } from './text';
import {
	groupsAround,
	layerOf,
	pickAt,
	rowsOf,
	topmost,
	treeOf,
	within,
	type Item,
	type Layer
} from './tree';
import { count, kindName, shapeLabel } from './words';

export type Tool = 'select' | 'points' | ShapeKind;

/** As many keys as wanted between two, short ones however many. */
export function keysBetween(
	host: Pick<DrawingHost, 'keyBetween'>,
	a: string | null,
	b: string | null,
	n: number
): string[] {
	if (n <= 0) return [];
	if (b === null) {
		const out: string[] = [];
		for (let at = a; out.length < n;) out.push((at = host.keyBetween(at, null)));
		return out;
	}
	const mid = host.keyBetween(a, b);
	const left = (n - 1) >> 1;
	return [...keysBetween(host, a, mid, left), mid, ...keysBetween(host, mid, b, n - 1 - left)];
}

/**
 * The keys that `n` more get in a list of rows, above the first `below` of them. Two windows can
 * have given two rows the same key: nothing fits between those, so they go above both.
 */
function keysIn(
	host: Pick<DrawingHost, 'keyBetween'>,
	rows: readonly { sortKey: string }[],
	below: number,
	n: number
): string[] {
	const under = rows[below - 1]?.sortKey ?? null;
	const over = rows.slice(below).find((s) => under === null || s.sortKey > under);
	return keysBetween(host, under, over?.sortKey ?? null, n);
}

/** Where one is in a list, by its row: a list may have been made anew since. */
const placeOf = (list: readonly (Item | Layer)[], one: Item | Layer) =>
	list.findIndex((x) => x.shape?.id === one.shape?.id);

const NO_ROOM = `A drawing holds ${MAX_SHAPES.toLocaleString('en-US')} shapes at most.`;

export class Board {
	readonly host: DrawingHost;
	readonly readonly: boolean;
	readonly history: History;

	tool = $state<Tool>('select');
	readonly selection = new SvelteSet<string>();
	/** The group whose shapes are picked one by one. */
	inside = $state<string | null>(null);
	/** Where new shapes go, if it is there to be drawn on. */
	#active = $state<string | null>(null);
	/** Shapes a gesture is changing, drawn in place of their rows until it ends. */
	draft = $state.raw<ReadonlyMap<string, Shape> | null>(null);
	/** A shape being drawn, before it is made. */
	adding = $state.raw<Shape | null>(null);
	paint = $state.raw<Paint>()!;

	readonly stored = $derived.by(() => this.host.shapes);
	readonly tree = $derived(treeOf(this.stored));
	readonly #storedById = $derived(new Map(this.stored.map((s) => [s.id, s])));
	readonly byId = $derived.by((): Map<string, Shape> => {
		if (!this.draft && !this.adding) return this.#storedById;
		const map = new Map(this.#storedById);
		for (const [id, s] of this.draft ?? []) if (map.has(id)) map.set(id, s);
		if (this.adding) map.set(this.adding.id, this.adding);
		return map;
	});

	/** What is picked, groups whole. A layer is picked alone. */
	readonly picked = $derived(topmost(this.tree, this.selection));
	readonly layer = $derived(
		this.tree.layers.find((l) => this.selection.has(l.shape?.id ?? '')) ?? null
	);
	/** Of what is picked, what can be changed: nothing in a locked layer or group. */
	readonly free = $derived(this.picked.filter((i) => !i.locked));
	/** The shapes in that, as they are drawn now. */
	readonly leaves = $derived(this.free.flatMap(within).map((s) => this.byId.get(s.id) ?? s));
	readonly single = $derived(
		this.free.length === 1 && this.free[0].shape.kind !== 'group' ? this.leaves[0] : null
	);
	/** The box around what can be changed. One shape's own, before it is turned. */
	readonly box = $derived.by((): Box | null => {
		if (this.single && !isJoin(this.single.kind)) return this.single.box;
		return union(this.leaves.map((s) => extentOf(s, this.byId)));
	});
	readonly turn = $derived(
		this.single
			? (this.single.style.turn ?? 0)
			: this.free.length === 1
				? (this.free[0].shape.style.turn ?? 0)
				: 0
	);

	constructor(host: DrawingHost, readonly: boolean) {
		this.host = host;
		this.readonly = readonly;
		this.history = new History(host);
	}

	label = (s: Shape) => shapeLabel(s, this.byId);
	#say(items: Item[]) {
		return items.length === 1 ? this.label(items[0].shape) : count(items.length, 'shape');
	}

	// Picking.

	pick(id: string, more = false) {
		if (more) {
			if (this.selection.has(id)) this.selection.delete(id);
			else this.selection.add(id);
		} else if (!this.selection.has(id) || this.selection.size > 1) {
			this.selection.clear();
			this.selection.add(id);
		}
		// A first layer without a row goes by an empty ID.
		if (id === '' || this.byId.get(id)?.kind === 'layer') {
			for (const other of [...this.selection]) if (other !== id) this.selection.delete(other);
			this.#active = id;
		} else {
			if (this.layer) this.selection.delete(this.layer.shape?.id ?? '');
			this.#active = layerOf(this.tree, id).shape?.id ?? null;
		}
	}
	clear() {
		this.selection.clear();
	}
	/** What picking a shape on the canvas picks: its group, unless that is open. */
	target = (id: string) => pickAt(this.tree, id, this.inside);
	/** Opens a group, to pick what is in it, or closes it with null. */
	enter(id: string | null) {
		this.inside = id;
	}
	/** One step out of the group that is open. Whether there was one. */
	leave(): boolean {
		const at = this.inside;
		if (!at) return false;
		this.inside = groupsAround(this.tree, at)[0] ?? null;
		this.clear();
		if (this.tree.items.has(at)) this.pick(at);
		return true;
	}
	pickAll() {
		this.clear();
		const open = (items: Item[]) => items.filter((i) => !i.hidden && !i.locked);
		const group = this.inside ? this.tree.items.get(this.inside) : undefined;
		const all = group ? open(group.items) : this.tree.layers.flatMap((l) => open(l.items));
		for (const i of all) this.selection.add(i.shape.id);
		this.host.announce(`${count(all.length, 'shape')} picked`);
	}

	/** The layer new shapes go in: the one last used, or the highest that can be seen and changed. */
	#into(): Layer | null {
		const open = (l: Layer) => !l.hidden && !l.locked;
		const layers = this.tree.layers;
		const last = layers.find((l) => (l.shape?.id ?? null) === this.#active);
		return last && open(last) ? last : (layers.filter(open).at(-1) ?? null);
	}

	// Making shapes.

	#topKey(): string | null {
		let top: string | null = null;
		for (const s of this.stored)
			if (s.kind !== 'layer' && (top === null || s.sortKey > top)) top = s.sortKey;
		return top;
	}

	blank(kind: ShapeKind, box: Box, more: Partial<Shape> = {}): Shape {
		return shapeFrom({
			id: this.host.newId(),
			kind,
			box,
			sortKey: this.host.keyBetween(this.#topKey(), null),
			...more
		});
	}

	#hasRoom(more: number): boolean {
		if (this.stored.length + more <= MAX_SHAPES) return true;
		this.host.fail(NO_ROOM);
		return false;
	}

	/** Makes shapes as one step, and picks them. */
	async make(shapes: Shape[], said?: string): Promise<boolean> {
		if (!this.#hasRoom(shapes.length)) return false;
		const layer = this.#into();
		if (!layer) {
			this.host.fail('Every layer is hidden or locked. Show or unlock one to draw in it.');
			return false;
		}
		const ids = new Set(shapes.map((s) => s.id));
		// In the layer in use, but for those in a group that is made with them.
		const into = shapes.map((s) => {
			if (s.kind === 'layer' || (s.style.in && ids.has(s.style.in))) return s;
			const style = { ...s.style };
			if (layer.shape) style.in = layer.shape.id;
			else delete style.in;
			return { ...s, style };
		});
		await this.history.apply(into.map(made));
		this.clear();
		this.enter(null);
		for (const s of into) if (!(s.style.in && ids.has(s.style.in))) this.selection.add(s.id);
		this.host.announce(
			said ??
				`Added ${shapes.length === 1 ? this.label(shapes[0]).toLowerCase() : count(shapes.length, 'shape')}`
		);
		return true;
	}

	/** A shape of the usual size about a point. */
	usual(kind: ShapeKind, [x, y]: Point): Shape {
		const [w, h] = usualSize(kind);
		const at = this.host.snap ? snapTo : (n: number) => n;
		if (isJoin(kind))
			return lineThrough(
				this.blank(kind, { x, y, w: 0, h: 0 }),
				[x - 80, y],
				[x + 80, y],
				null,
				null
			);
		return this.blank(kind, { x: at(x - w / 2), y: at(y - h / 2), w, h });
	}

	// Changing what is picked.

	/** Saves how shapes have become, as one step. */
	async commit(after: Shape[], said?: string, more: Change[] = []): Promise<boolean> {
		const changes = after.flatMap((a) => {
			const before = this.#storedById.get(a.id);
			const change = before && changed(before, a);
			return change ? [change] : [];
		});
		if (!changes.length && !more.length) return false;
		await this.history.apply([...changes, ...more]);
		if (said) this.host.announce(said);
		return true;
	}
	/** Shows shapes as they would become, without saving it. */
	show(after: Shape[] | null) {
		this.draft = after && new Map(after.map((s) => [s.id, s]));
	}
	/** Ends a gesture: what it showed is saved. */
	async settle(said?: string) {
		const after = this.draft ? [...this.draft.values()] : [];
		// The rows change before the drafts go, so nothing jumps back in between.
		const saved = this.commit(after, said);
		this.draft = null;
		return saved;
	}

	restyledBy(change: StyleChange, of = this.leaves): Shape[] {
		return of.map((s) => {
			const next = { ...s, style: restyled(s.style, change) };
			return isLine(s.kind)
				? next
				: { ...next, box: { ...next.box, h: heightFor(next, this.paint.measure) } };
		});
	}
	restyle(change: StyleChange, said: string, of = this.leaves) {
		this.draft = null;
		return this.commit(this.restyledBy(change, of), said);
	}

	moveBy(dx: number, dy: number, of = this.leaves): Shape[] {
		// A line between two shapes goes where they do.
		return of.filter((s) => !(isJoin(s.kind) && s.fromId && s.toId)).map((s) => moved(s, dx, dy));
	}
	nudge(dx: number, dy: number) {
		return this.commit(this.moveBy(dx, dy), `Moved ${this.#say(this.free)}`);
	}

	/** What is picked as it is when its box becomes another. */
	resized(from: Box, to: Box, of = this.leaves, words = true): Shape[] {
		if (of.length === 1 && !isJoin(of[0].kind) && this.single) {
			const next = sized(of[0], to);
			return [words ? { ...next, box: { ...to, h: heightFor(next, this.paint.measure) } } : next];
		}
		return scaled(of, this.byId, from, to);
	}
	/** Sets where the box around what is picked begins, or how large it is. */
	async setBox(part: keyof Box, value: number) {
		const from = this.box;
		if (!from) return;
		const said = `Moved ${this.#say(this.free)}`;
		if (part === 'x' || part === 'y') {
			const by = value - from[part];
			await this.commit(part === 'x' ? this.moveBy(by, 0) : this.moveBy(0, by), said);
			return;
		}
		const to = { ...from, [part]: Math.max(1, value) };
		if (!this.single && !stretches(this.leaves)) {
			// What is aslant in a group can't be made wider alone: all of it grows.
			const k = to[part] / (from[part] || 1);
			[to.w, to.h] = [from.w * k, from.h * k];
		}
		await this.commit(this.resized(from, to), `Resized ${this.#say(this.free)}`);
	}
	turnedTo(degrees: number, of = this.leaves, box = this.box): Shape[] {
		if (this.single) return isJoin(this.single.kind) ? of : of.map((s) => withTurn(s, degrees));
		return box ? turnedAll(of, this.byId, center(box), degrees - this.turn) : of;
	}
	/** Turns what is picked to an angle. A group remembers it. */
	setTurn(degrees: number, after = this.turnedTo(degrees)) {
		const item = this.free.length === 1 ? this.free[0].shape : null;
		const all = item?.kind === 'group' ? [...after, withTurn(item, degrees)] : after;
		return this.commit(all, `Turned to ${plainAngle(degrees)} degrees`);
	}
	flip(across: boolean) {
		return this.commit(
			flipped(this.leaves, this.byId, across),
			across ? 'Flipped left to right' : 'Flipped top to bottom'
		);
	}
	/** How see-through what is picked is: a group as one. */
	setOpacity(opacity: number) {
		const style: StyleChange = { opacity: opacity >= 1 ? null : Math.max(0, opacity) };
		const of = this.layer ? [this.#rowed(this.layer)] : this.free.map((i) => i.shape);
		return this.#onRows(of, style, `${Math.round((1 - opacity) * 100)} percent see-through`);
	}

	#units() {
		return this.free
			.filter((i) => !isJoin(i.shape.kind))
			.map((i) => {
				const of = within(i);
				return { of, box: union(of.map((s) => extentOf(s, this.byId))) };
			})
			.filter((u): u is { of: Shape[]; box: Box } => !!u.box);
	}
	/** How many there are to line up. */
	readonly units = $derived(this.#units().length);
	#shift(units: { of: Shape[] }[], by: Point[], said: string) {
		return this.commit(
			units.flatMap((u, i) => (by[i][0] || by[i][1] ? this.moveBy(...by[i], u.of) : [])),
			said
		);
	}
	align(how: Alignment) {
		const units = this.#units();
		if (units.length < 2) return;
		const by = alignBy(
			units.map((u) => u.box),
			how
		);
		return this.#shift(units, by, `Lined up ${count(units.length, 'shape')}`);
	}
	space(across: boolean) {
		const units = this.#units();
		if (units.length < 3) return;
		const by = spaceBy(
			units.map((u) => u.box),
			across
		);
		return this.#shift(units, by, `Spaced out ${count(units.length, 'shape')}`);
	}

	async remove() {
		if (this.layer) return this.removeLayer(this.layer);
		if (!this.free.length) return;
		const rows = this.free.flatMap(rowsOf);
		const gone = new Set(rows.map((s) => s.id));
		// Lines on a shape that goes go with it.
		for (const s of this.stored)
			if ((s.fromId && gone.has(s.fromId)) || (s.toId && gone.has(s.toId))) gone.add(s.id);
		await this.history.apply([...gone].map(removed));
		this.clear();
		const shapes = [...gone].filter((id) => !holds(this.byId.get(id)?.kind ?? 'rect')).length;
		this.host.announce(`Deleted ${count(shapes || gone.size, 'shape')}`);
	}

	async duplicate() {
		const rows = this.free.flatMap(rowsOf);
		if (!rows.length) return;
		const ids = new Map(rows.map((s) => [s.id, this.host.newId()]));
		const top = new Set(this.free.map((i) => i.shape.id));
		const keys = keysBetween(this.host, this.#topKey(), null, rows.length);
		const by = GRID * 2;
		const copies = rows.map((s, i) => {
			let next = s;
			if (isJoin(s.kind)) {
				// An end on a shape that is not copied stays where it was, on nothing.
				const { a, b } = endsOf(s, this.byId);
				next = lineThrough(s, a, b, idIn(ids, s.fromId), idIn(ids, s.toId));
			}
			const style = { ...next.style };
			if (style.in && !top.has(s.id)) style.in = ids.get(style.in) ?? style.in;
			return { ...moved(next, by, by), id: ids.get(s.id)!, style, sortKey: keys[i] };
		});
		if (!this.#hasRoom(copies.length)) return;
		const picked = this.free.map((i) => ids.get(i.shape.id)!);
		await this.history.apply(copies.map(made));
		this.clear();
		for (const id of picked) this.selection.add(id);
		this.host.announce(`Duplicated ${count(picked.length, 'shape')}`);
	}

	/** Joins the two shapes picked with an arrow. */
	readonly pair = $derived(
		this.free.length === 2 && this.free.every((i) => joinable(i.shape.kind))
			? this.free.map((i) => i.shape)
			: null
	);
	async join() {
		if (!this.pair) return;
		const [a, b] = this.pair;
		const line = this.blank('arrow', { x: 0, y: 0, w: 0, h: 0 });
		await this.make([lineThrough(line, center(a.box), center(b.box), a.id, b.id)]);
	}

	// Order, groups and layers.

	#siblings(id: string): Item[] {
		const into = this.tree.parents.get(id) ?? null;
		const group = into && this.tree.items.get(into);
		if (group) return group.items;
		return this.tree.layers.find((l) => (l.shape?.id ?? null) === into)?.items ?? [];
	}

	/** To the front or the back of what each is in. */
	async order(front: boolean) {
		const after: Shape[] = [];
		const homes = new Map<string | null, Item[]>();
		for (const i of this.free) {
			const home = this.tree.parents.get(i.shape.id) ?? null;
			homes.set(home, [...(homes.get(home) ?? []), i]);
		}
		for (const items of homes.values()) {
			const mine = new Set(items.map((i) => i.shape.id));
			const rest = this.#siblings(items[0].shape.id).filter((i) => !mine.has(i.shape.id));
			const keys = front
				? keysBetween(this.host, rest.at(-1)?.shape.sortKey ?? null, null, items.length)
				: keysBetween(this.host, null, rest[0]?.shape.sortKey ?? null, items.length);
			items.forEach((i, n) => after.push({ ...i.shape, sortKey: keys[n] }));
		}
		await this.commit(after, front ? 'Brought to the front' : 'Sent to the back');
	}

	/** Puts shapes or groups in a group or layer (null: a first layer without a row), above what is `under`. */
	#put(items: Item[], into: string | null, siblings: Item[], under: number): Shape[] {
		const mine = new Set(items.map((i) => i.shape.id));
		const rest = siblings.filter((i) => !mine.has(i.shape.id)).map((i) => i.shape);
		const below = siblings.slice(0, under).filter((i) => !mine.has(i.shape.id)).length;
		const keys = keysIn(this.host, rest, below, items.length);
		return items.map(({ shape: s }, i) => ({
			...s,
			style: restyled(s.style, { in: into }),
			sortKey: keys[i]
		}));
	}

	async group() {
		const items = this.free;
		if (items.length < 2 || !this.#hasRoom(1)) return;
		const last = items.at(-1)!;
		const homes = new Set(items.map((i) => this.tree.parents.get(i.shape.id) ?? null));
		// Those of several places go where the highest is, unless that is in one of the groups.
		const into =
			homes.size === 1 ? [...homes][0] : (layerOf(this.tree, last.shape.id).shape?.id ?? null);
		const box = this.box ?? last.shape.box;
		const group = this.blank('group', { x: box.x, y: box.y, w: 0, h: 0 });
		const siblings =
			homes.size === 1 ? this.#siblings(last.shape.id) : layerOf(this.tree, last.shape.id).items;
		const at = placeOf(siblings, last);
		const [key] =
			at < 0
				? [group.sortKey]
				: keysIn(
						this.host,
						siblings.map((x) => x.shape),
						at + 1,
						1
					);
		const keys = homes.size === 1 ? null : keysBetween(this.host, null, null, items.length);
		const row = { ...group, sortKey: key, style: into ? { in: into } : {} };
		await this.commit(
			items.map(({ shape: s }, i) => ({
				...s,
				style: { ...s.style, in: row.id },
				sortKey: keys?.[i] ?? s.sortKey
			})),
			`Grouped ${count(items.length, 'shape')}`,
			[made(row)]
		);
		this.clear();
		this.selection.add(row.id);
	}

	async ungroup() {
		const groups = this.free.filter((i) => i.shape.kind === 'group');
		if (!groups.length) return;
		const after: Shape[] = [];
		for (const g of groups) {
			const siblings = this.#siblings(g.shape.id);
			const into = this.tree.parents.get(g.shape.id) ?? null;
			const keys = keysIn(
				this.host,
				siblings.filter((x) => x.shape.id !== g.shape.id).map((x) => x.shape),
				placeOf(siblings, g),
				g.items.length
			);
			const through = g.shape.style.opacity ?? 1;
			g.items.forEach(({ shape: s }, i) => {
				const change: StyleChange = { in: into };
				if (through < 1) change.opacity = (s.style.opacity ?? 1) * through;
				after.push({ ...s, style: restyled(s.style, change), sortKey: keys[i] });
			});
		}
		await this.commit(
			after,
			'Ungrouped',
			groups.map((g) => removed(g.shape.id))
		);
		this.clear();
		this.enter(null);
		for (const s of after) this.selection.add(s.id);
	}
	readonly hasGroup = $derived(this.free.some((i) => i.shape.kind === 'group'));

	/** A layer's row, or what it would be for a first layer that has none yet. */
	#rowed(layer: Layer): Shape {
		if (layer.shape) return layer.shape;
		const first = this.tree.layers.find((l) => l.shape)?.shape?.sortKey ?? null;
		return shapeFrom({
			id: this.host.newId(),
			kind: 'layer',
			box: { x: 0, y: 0, w: 0, h: 0 },
			sortKey: this.host.keyBetween(null, first),
			style: { base: true }
		});
	}
	/** Changes the style of rows, making the first layer's if it has none. */
	#onRows(of: Shape[], style: StyleChange, said: string) {
		const isThere = (s: Shape) => this.#storedById.has(s.id);
		const next = of.map((s) => ({ ...s, style: restyled(s.style, style) }));
		return this.commit(next.filter(isThere), said, next.filter((s) => !isThere(s)).map(made));
	}

	layerName = (l: Layer) => l.shape?.style.name || `Layer ${placeOf(this.tree.layers, l) + 1}`;

	async addLayer() {
		if (!this.#hasRoom(2)) return;
		const layers = this.tree.layers;
		const bare = layers.find((l) => !l.shape);
		const base = bare && this.#rowed(bare);
		const top = layers.at(-1)?.shape?.sortKey ?? base?.sortKey ?? null;
		const taken = new Set(layers.map(this.layerName));
		let n = layers.length + 1;
		while (taken.has(`Layer ${n}`)) n++;
		const layer = shapeFrom({
			id: this.host.newId(),
			kind: 'layer',
			box: { x: 0, y: 0, w: 0, h: 0 },
			sortKey: this.host.keyBetween(top, null),
			style: { name: `Layer ${n}` }
		});
		await this.history.apply([...(base ? [made(base)] : []), made(layer)]);
		this.pick(layer.id);
		this.host.announce(`Added Layer ${n}`);
		return layer.id;
	}

	async removeLayer(layer: Layer) {
		if (this.tree.layers.length < 2) {
			this.host.fail('A drawing has at least one layer.');
			return;
		}
		if (layer.locked) return;
		const name = this.layerName(layer);
		const gone = new Set(rowsOf(layer).map((s) => s.id));
		for (const s of this.stored)
			if ((s.fromId && gone.has(s.fromId)) || (s.toId && gone.has(s.toId))) gone.add(s.id);
		await this.history.apply([...gone].map(removed));
		this.clear();
		this.host.announce(`Deleted ${name}`);
	}

	/** Names, hides, shows, locks or unlocks a layer, a group or a shape. */
	mark(of: Item | Layer, style: Pick<ShapeStyle, 'name' | 'hidden' | 'locked'>, said: string) {
		const change: StyleChange = {};
		if ('name' in style) change.name = cleanName(style.name ?? '') || null;
		if ('hidden' in style) change.hidden = style.hidden || null;
		if ('locked' in style) change.locked = style.locked || null;
		const row = of.shape ?? this.#rowed(of as Layer);
		return this.#onRows([row], change, said);
	}

	/** Puts what is picked at the top of a layer. */
	toLayer(layer: Layer) {
		if (layer.locked || !this.free.length) return;
		const id = layer.shape?.id ?? null;
		return this.commit(
			this.#put(this.free, id, layer.items, layer.items.length),
			`Moved to ${this.layerName(layer)}`
		);
	}

	/** Moves one in the list a step up or down: past its neighbor, and at the end out of its group or to the next layer. */
	async step(id: string, up: boolean) {
		const layers = this.tree.layers;
		const at = layers.findIndex((l) => l.shape?.id === id);
		if (at >= 0 || id === '') return this.#stepLayer(Math.max(at, 0), up);
		const item = this.tree.items.get(id);
		if (!item || item.locked) return;
		const siblings = this.#siblings(id);
		const i = placeOf(siblings, item);
		const into = this.tree.parents.get(id) ?? null;
		const group = into ? this.tree.items.get(into) : undefined;
		let after: Shape[];
		if (up ? i < siblings.length - 1 : i > 0)
			after = this.#put([item], into, siblings, up ? i + 2 : i - 1);
		else if (group) {
			const around = this.#siblings(group.shape.id);
			const g = placeOf(around, group);
			after = this.#put(
				[item],
				this.tree.parents.get(group.shape.id) ?? null,
				around,
				up ? g + 1 : g
			);
		} else {
			const l = layers.findIndex((x) => (x.shape?.id ?? null) === into);
			const next = layers[up ? l + 1 : l - 1];
			if (!next || next.locked) return;
			after = this.#put([item], next.shape?.id ?? null, next.items, up ? 0 : next.items.length);
		}
		await this.commit(after, up ? 'Moved up' : 'Moved down');
	}
	async #stepLayer(at: number, up: boolean) {
		const layers = this.tree.layers;
		const to = up ? at + 1 : at - 1;
		if (!layers[to]) return;
		return this.placeLayer(layers[at], up ? to + 1 : to);
	}
	/** Puts a layer so that it is above `under` of the others there are now. */
	async placeLayer(layer: Layer, under: number) {
		const layers = this.tree.layers;
		// A first layer without a row is below all: it needs one to be anywhere else.
		const rows = layers.map((l) => (l.shape || !layer.shape ? l.shape : this.#rowed(l)));
		const mine = this.#rowed(layer);
		const others = (list: (Shape | null)[]) =>
			list.filter((s): s is Shape => !!s && s.id !== mine.id);
		const [sortKey] = keysIn(this.host, others(rows), others(rows.slice(0, under)).length, 1);
		const fresh = layers.flatMap((l, i) => (!l.shape && layer.shape ? [rows[i]!] : []));
		const next = { ...mine, sortKey };
		await this.commit(layer.shape ? [next] : [], 'Moved the layer', [
			...fresh.map(made),
			...(layer.shape ? [] : [made(next)])
		]);
	}

	/** Drops one of the list on another: above it, below it, or into it. */
	async drop(id: string, on: string, where: 'above' | 'below' | 'into') {
		if (id === on) return;
		const layers = this.tree.layers;
		const layerAt = (x: string) => layers.findIndex((l) => (l.shape?.id ?? '') === x);
		const mine = layerAt(id);
		const target = layerAt(on);
		if (mine >= 0) {
			if (target >= 0) await this.placeLayer(layers[mine], where === 'below' ? target : target + 1);
			return;
		}
		const item = this.tree.items.get(id);
		// What is picked with it comes along.
		const items = this.free.some((i) => i.shape.id === id)
			? this.free
			: item && !item.locked
				? [item]
				: [];
		if (!items.length) return;
		if (target >= 0) {
			const l = layers[target];
			if (!l.locked)
				await this.commit(
					this.#put(items, l.shape?.id ?? null, l.items, l.items.length),
					`Moved to ${this.layerName(l)}`
				);
			return;
		}
		const to = this.tree.items.get(on);
		if (!to || to.locked) return;
		const around = [on, ...groupsAround(this.tree, on)];
		if (items.some((i) => around.includes(i.shape.id))) return;
		if (where === 'into' && to.shape.kind === 'group') {
			await this.commit(this.#put(items, on, to.items, to.items.length), 'Moved into the group');
			return;
		}
		const siblings = this.#siblings(on);
		const at = placeOf(siblings, to);
		await this.commit(
			this.#put(
				items,
				this.tree.parents.get(on) ?? null,
				siblings,
				where === 'below' ? at : at + 1
			),
			'Moved'
		);
	}

	/** The layer what is picked is in, by ID (empty without a row), or null for several. */
	readonly homeOfPicked = $derived.by((): string | null => {
		const homes = new Set(this.free.map((i) => layerOf(this.tree, i.shape.id).shape?.id ?? ''));
		return homes.size === 1 ? [...homes][0] : null;
	});

	// The points of a curve.

	/** The point that is picked, of the one path that is. */
	node = $state.raw<path.NodeAt | null>(null);
	/** The path whose points are being edited. */
	readonly curve = $derived(
		this.tool === 'points' && this.single?.kind === 'path' ? this.single : null
	);
	readonly parts = $derived(this.curve ? path.partsOf(this.curve) : []);
	/** The point that is picked, if it is there still. */
	readonly nodeAt = $derived(
		this.node ? (this.parts[this.node.part]?.nodes[this.node.node] ?? null) : null
	);

	/** Edits the points of what is picked. A line drawn by hand becomes a curve with a few of them. */
	async editPoints() {
		this.tool = 'points';
		this.node = null;
		const s = this.single;
		if (s?.kind !== 'pen') return;
		const [drawn] = path.partsOf(s);
		if (!drawn) return;
		const part = path.curveThrough(
			path.thin(
				drawn.nodes.map((n) => n.at),
				1.5
			),
			false
		);
		const { frame: _frame, ...style } = s.style;
		void _frame;
		const curve = this.blank('path', s.box, {
			sortKey: s.sortKey,
			style: { cap: 'round', join: 'round', width: 2.5, ...style }
		});
		await this.history.apply([made(reshaped(curve, [part])), removed(s.id)]);
		this.clear();
		this.selection.add(curve.id);
		this.host.announce('Made into a curve');
	}

	/** Gives the path other points, as one step. Without any left it goes. */
	async reshape(parts: path.PathPart[], said: string) {
		const s = this.curve;
		if (!s) return;
		if (path.countOf(parts) > MAX_POINTS) {
			this.host.fail(`A curve holds ${MAX_POINTS.toLocaleString('en-US')} points at most.`);
			return;
		}
		if (parts.length) await this.commit([reshaped(s, parts)], said);
		else await this.remove();
	}
	movePoint(dx: number, dy: number) {
		if (this.node)
			return this.reshape(path.moveNode(this.parts, this.node, [dx, dy]), 'Moved the point');
	}
	smooth(on: boolean) {
		if (this.node)
			return this.reshape(path.setSmooth(this.parts, this.node, on), on ? 'Smooth' : 'A corner');
	}
	/** Puts a point in after the one that is picked, or where it is asked for. */
	async addPoint(at: path.NodeAt | null = this.node, t = 0.5) {
		const part = at && this.parts[at.part];
		if (!at || !part) return;
		// After the last point of an open line there is nothing: before it, then.
		const node = !part.closed && at.node === part.nodes.length - 1 ? at.node - 1 : at.node;
		await this.reshape(path.addNode(this.parts, { ...at, node }, t), 'Added a point');
		this.node = { part: at.part, node: node + 1 };
	}
	async removePoint() {
		const at = this.node;
		if (!at) return;
		this.node = null;
		await this.reshape(path.removeNode(this.parts, at), 'Deleted the point');
		const n = this.parts[at.part]?.nodes.length ?? 0;
		if (n) this.node = { part: at.part, node: Math.min(at.node, n - 1) };
	}
	closeCurve(on: boolean) {
		const part = this.node?.part ?? 0;
		return this.reshape(path.setClosed(this.parts, part, on), on ? 'Closed' : 'Opened');
	}

	/** Puts in shapes that were read from a file, above all others. */
	insert(shapes: Shape[], said: string) {
		const order = [...shapes].sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
		const keys = keysBetween(this.host, this.#topKey(), null, order.length);
		return this.make(
			order.map((s, i) => ({ ...s, sortKey: keys[i] })),
			said
		);
	}

	/** What the panel calls what is picked. */
	readonly title = $derived.by(() => {
		if (this.layer) return `Layer: ${this.layerName(this.layer)}`;
		if (this.picked.length > 1) return count(this.picked.length, 'shape');
		const s = this.picked[0]?.shape;
		if (!s) return '';
		return s.kind === 'group' && s.style.name ? `Group: ${s.style.name}` : kindName(s.kind);
	});
}

const idIn = (ids: Map<string, string>, id: string | null) => (id ? (ids.get(id) ?? null) : null);
