// Layers and groups. Each is a row like any shape, and what is in one says so itself, so two
// people who sort out the same drawing change different rows. A group that is deleted while
// someone puts a shape in it leaves the shape in the first layer: whatever the rows say, every
// shape is somewhere, once.
import { bySort, holds, type Shape } from './model';

/** How deep groups go in groups. */
export const DEEPEST = 32;

export interface Item {
	shape: Shape;
	/** What is in it, lowest first: only in a group. */
	items: Item[];
	/** Hidden or locked itself, or in something that is. */
	hidden: boolean;
	locked: boolean;
}

export interface Layer {
	/** The layer's row. The first layer has none until it is given a name, hidden, locked or moved. */
	shape: Shape | null;
	items: Item[];
	hidden: boolean;
	locked: boolean;
}

export interface Tree {
	/** Lowest first. There is always one. */
	layers: Layer[];
	/** Every shape and group, by ID. */
	items: Map<string, Item>;
	/** What a shape or group is in: a group, a layer, or null for a first layer without a row. */
	parents: Map<string, string | null>;
	/** The shapes there are to see, in the order they are drawn. Groups and layers are not among them. */
	shown: Shape[];
	/** All that is drawn, hidden or not, in that order. */
	all: Shape[];
}

export function treeOf(shapes: readonly Shape[]): Tree {
	const sorted = [...shapes].sort(bySort);
	const byId = new Map(sorted.map((s) => [s.id, s]));
	const rows = sorted.filter((s) => s.kind === 'layer');
	// Two windows may each have given the first layer a row. One counts, the same one for all.
	const base = rows
		.filter((s) => s.style.base === true)
		.reduce<Shape | null>((a, b) => (a && a.id < b.id ? a : b), null);
	const first = base?.id ?? null;

	const parents = new Map<string, string | null>();
	for (const s of sorted) {
		if (s.kind === 'layer') continue;
		const into = typeof s.style.in === 'string' ? byId.get(s.style.in) : undefined;
		parents.set(s.id, into && into !== s && holds(into.kind) ? into.id : first);
	}
	unwind(sorted, parents, first);

	const items = new Map<string, Item>();
	const inside = new Map<string | null, Item[]>();
	for (const shape of sorted) {
		if (shape.kind === 'layer') continue;
		const item: Item = { shape, items: [], hidden: false, locked: false };
		items.set(shape.id, item);
		const into = parents.get(shape.id)!;
		const list = inside.get(into);
		if (list) list.push(item);
		else inside.set(into, [item]);
	}

	const shown: Shape[] = [];
	const all: Shape[] = [];
	const settle = (item: Item, above: { hidden: boolean; locked: boolean }) => {
		item.hidden = above.hidden || item.shape.style.hidden === true;
		item.locked = above.locked || item.shape.style.locked === true;
		if (item.shape.kind === 'group') {
			item.items = inside.get(item.shape.id) ?? [];
			for (const i of item.items) settle(i, item);
			return;
		}
		all.push(item.shape);
		if (!item.hidden) shown.push(item.shape);
	};
	// A first layer without a row shows when something is in it, or there is no other.
	const bare = !base && (!rows.length || inside.has(null));
	const layers = (bare ? [null, ...rows] : rows).map((shape): Layer => {
		const layer = {
			shape,
			items: inside.get(shape?.id ?? null) ?? [],
			hidden: shape?.style.hidden === true,
			locked: shape?.style.locked === true
		};
		for (const i of layer.items) settle(i, layer);
		return layer;
	});
	return { layers, items, parents, shown, all };
}

/** Groups that are in each other, as two windows can leave them, or too deep, go to the first layer. */
function unwind(
	sorted: readonly Shape[],
	parents: Map<string, string | null>,
	first: string | null
) {
	const depth = new Map<string | null, number>();
	for (const s of sorted) {
		if (s.kind !== 'group') continue;
		const way: string[] = [];
		let at: string | null = s.id;
		while (at !== null && parents.has(at) && !depth.has(at)) {
			const from = way.indexOf(at);
			if (from >= 0) {
				// A circle: it is opened at the same place in every window.
				const open = way.slice(from).reduce((a, b) => (a < b ? a : b));
				parents.set(open, first);
				const cut = way.indexOf(open);
				way.splice(cut + 1);
				at = first;
				break;
			}
			way.push(at);
			at = parents.get(at)!;
		}
		let deep = depth.get(at) ?? 0;
		for (const id of way.reverse()) {
			deep++;
			if (deep > DEEPEST) {
				parents.set(id, first);
				deep = 1;
			}
			depth.set(id, deep);
		}
	}
}

/** What a shape is in, from the nearest group out, layers left out. */
export function groupsAround(tree: Tree, id: string): string[] {
	const out: string[] = [];
	for (let at = tree.parents.get(id); at && tree.items.has(at); at = tree.parents.get(at))
		out.push(at);
	return out;
}

/** The layer a shape is in. */
export function layerOf(tree: Tree, id: string): Layer {
	const top = groupsAround(tree, id).at(-1) ?? id;
	const into = tree.parents.get(top) ?? null;
	return tree.layers.find((l) => (l.shape?.id ?? null) === into) ?? tree.layers[0];
}

/** The shapes in a group or layer, those in its groups too. One that is a shape itself is all there is in it. */
export function within(item: Item | Layer): Shape[] {
	if (item.shape && !holds(item.shape.kind)) return [item.shape];
	return item.items.flatMap(within);
}
/** The rows of a group or layer and all in it. */
export const rowsOf = (item: Item | Layer): Shape[] => [
	...(item.shape ? [item.shape] : []),
	...item.items.flatMap(rowsOf)
];

/**
 * What a click on a shape picks: the outermost group it is in, or, once in a group, what is
 * directly in that.
 */
export function pickAt(tree: Tree, id: string, inside: string | null): string {
	const way = [id, ...groupsAround(tree, id)];
	const at = inside ? way.indexOf(inside) : -1;
	return at > 0 ? way[at - 1] : way.at(-1)!;
}

/** Of what is picked, only what is in nothing else picked, in the order it is drawn. */
export function topmost(tree: Tree, ids: ReadonlySet<string>): Item[] {
	const out: Item[] = [];
	const look = (items: Item[]) => {
		for (const i of items) {
			if (ids.has(i.shape.id)) out.push(i);
			else look(i.items);
		}
	};
	for (const l of tree.layers) look(l.items);
	return out;
}
