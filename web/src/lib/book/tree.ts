// A project's sections as a tree, and where in it a section may go: which
// kinds hold which, and the places that moving one up, down, in or out leads
// to. (numbers.ts has the numbers chapters and parts take.) Pure, so the rules are tested
// without a replica; sync/data.ts writes what they answer.
import type { SectionKind, SectionRole } from './types';

/** How deep sections nest, as the server holds them to: one at the top is at depth 1. */
export const MAX_DEPTH = 6;

interface InTree {
	id: string;
	parentId: string | null;
}

/** What is inside a row of a tree at every depth, each after the one it is in. */
export function under<T extends InTree>(all: T[], id: string): T[] {
	const byParent = new Map<string | null, T[]>();
	for (const x of all) {
		const list = byParent.get(x.parentId);
		if (list) list.push(x);
		else byParent.set(x.parentId, [x]);
	}
	const out: T[] = [];
	const seen = new Set([id]);
	const walk = (parent: string) => {
		for (const x of byParent.get(parent) ?? []) {
			if (seen.has(x.id)) continue;
			seen.add(x.id);
			out.push(x);
			walk(x.id);
		}
	};
	walk(id);
	return out;
}

/** What the tree reads of a section. */
export interface TreeSection extends InTree {
	kind: SectionKind;
	role: SectionRole;
	title: string;
	numbered: boolean;
	sortKey: string;
}

export interface SectionNode<T extends TreeSection = TreeSection> {
	section: T;
	/** 1 at the top. */
	depth: number;
	children: SectionNode<T>[];
}

/**
 * The tree of a project's live sections, given in order. One whose parent is
 * gone (deleted on another device while this one was moved into it) shows at
 * the top, so no text is ever out of reach.
 */
export function treeOf<T extends TreeSection>(sections: T[]): SectionNode<T>[] {
	const ids = new Set(sections.map((s) => s.id));
	const byParent = new Map<string | null, T[]>();
	for (const s of sections) {
		const parent = s.parentId !== null && ids.has(s.parentId) ? s.parentId : null;
		const list = byParent.get(parent);
		if (list) list.push(s);
		else byParent.set(parent, [s]);
	}
	const seen = new Set<string>();
	const node = (section: T, depth: number): SectionNode<T> => {
		seen.add(section.id);
		const inside = (byParent.get(section.id) ?? []).filter((s) => !seen.has(s.id));
		return { section, depth, children: inside.map((s) => node(s, depth + 1)) };
	};
	const roots = (byParent.get(null) ?? []).map((s) => node(s, 1));
	// Two devices can each move one of a pair into the other: neither is under
	// the top until the server has refused one, and both show there meanwhile.
	for (const s of sections) if (!seen.has(s.id)) roots.push(node(s, 1));
	return roots;
}

/** The tree's sections from top to bottom, as they read. */
export function flat<T extends TreeSection>(tree: SectionNode<T>[]): SectionNode<T>[] {
	return tree.flatMap((n) => [n, ...flat(n.children)]);
}

/** Whether a section of one kind may be in another (null for the top). */
export function mayHold(parent: SectionKind | null, child: SectionKind): boolean {
	if (parent === null) return true;
	if (parent === 'part') return true;
	return parent === 'chapter' && child === 'scene';
}

/** A place among sections: a parent and the keys of the siblings around it. */
export interface Place {
	parentId: string | null;
	before: string | null;
	after: string | null;
}

/** How many levels a section and what is in it take. */
const levels = (n: SectionNode): number => 1 + Math.max(0, ...n.children.map(levels));

interface Found {
	node: SectionNode;
	/** Those it is in, from the top down. */
	above: SectionNode[];
	siblings: SectionNode[];
	at: number;
}

function find(tree: SectionNode[], id: string, above: SectionNode[] = []): Found | null {
	for (let i = 0; i < tree.length; i++) {
		if (tree[i].section.id === id) return { node: tree[i], above, siblings: tree, at: i };
		const inside = find(tree[i].children, id, [...above, tree[i]]);
		if (inside) return inside;
	}
	return null;
}

/** The place at an index of a parent's children, counted without the section moving. */
function placeAt(parentId: string | null, siblings: SectionNode[], at: number, moving = ''): Place {
	const others = siblings.filter((n) => n.section.id !== moving);
	return {
		parentId,
		before: others[at - 1]?.section.sortKey ?? null,
		after: others[at]?.section.sortKey ?? null
	};
}

/**
 * Where a new section goes: after the one selected when both can be in the
 * same place, inside it when it can hold the new one, or after whatever
 * holds it that can stand beside the new one. With nothing selected, last.
 */
export function placeForNew(tree: SectionNode[], kind: SectionKind, selected?: string): Place {
	const from = selected ? find(tree, selected) : null;
	if (!from) return beforeBackMatter(tree);
	const chain = [...from.above, from.node];
	for (let i = chain.length - 1; i >= 0; i--) {
		const n = chain[i];
		const holds = n.section.kind !== kind && mayHold(n.section.kind, kind) && n.depth < MAX_DEPTH;
		if (holds) {
			// Right after the one selected when that is inside, else last.
			const child = chain[i + 1];
			const at = child ? n.children.indexOf(child) + 1 : n.children.length;
			return placeAt(n.section.id, n.children, at);
		}
	}
	return placeAt(null, tree, tree.indexOf(chain[0]) + 1);
}

/** What comes at the end of a book, which new chapters go before. */
const BACK: SectionRole[] = ['epilogue', 'afterword', 'acknowledgments', 'about-author', 'also-by'];

const isBack = (s: TreeSection) => BACK.includes(s.role);
const isFront = (s: TreeSection) => s.kind === 'matter' && !isBack(s) && s.role !== 'other';

function beforeBackMatter(tree: SectionNode[]): Place {
	let at = tree.length;
	while (at > 0 && isBack(tree[at - 1].section)) at--;
	return placeAt(null, tree, at);
}

/**
 * Where a page of front or back matter goes: front matter after what front
 * matter there is, back matter at the end.
 */
export function placeForMatter(tree: SectionNode[], role: SectionRole): Place {
	if (BACK.includes(role) || role === 'other') return placeAt(null, tree, tree.length);
	let at = 0;
	while (at < tree.length && isFront(tree[at].section)) at++;
	return placeAt(null, tree, at);
}

export type Direction = 'up' | 'down' | 'in' | 'out';

/**
 * Where moving a section one step leads, or null when there is nowhere to
 * go. Up and down pass a sibling, and at an end go on into the next chapter
 * or part that can hold it (the last scene of a chapter moves down into the
 * next). In puts it last in the sibling above; out, right after its parent.
 */
export function placeToMove(tree: SectionNode[], id: string, way: Direction): Place | null {
	const from = find(tree, id);
	if (!from) return null;
	const { node, above, siblings, at } = from;
	const { kind } = node.section;
	const parent = above.at(-1) ?? null;
	const parentId = parent?.section.id ?? null;
	const fits = (n: SectionNode) =>
		mayHold(n.section.kind, kind) && n.depth + levels(node) <= MAX_DEPTH;
	if (way === 'in') {
		const into = siblings[at - 1];
		if (!into || !fits(into)) return null;
		return placeAt(into.section.id, into.children, into.children.length);
	}
	if (way === 'out') {
		if (!parent) return null;
		const around = above.at(-2) ?? null;
		if (!mayHold(around?.section.kind ?? null, kind)) return null;
		const list = around ? around.children : tree;
		return placeAt(around?.section.id ?? null, list, list.indexOf(parent) + 1);
	}
	const to = way === 'up' ? at - 1 : at + 1;
	if (to >= 0 && to < siblings.length) return placeAt(parentId, siblings, to, id);
	if (!parent) return null;
	// Past the end of its parent: into the nearest one before or after that
	// holds the same kind of thing.
	const order = flat(tree).filter((n) => n.section.kind === parent.section.kind);
	const next = order[order.indexOf(parent) + (way === 'up' ? -1 : 1)];
	if (!next || above.includes(next) || !fits(next)) return null;
	return placeAt(next.section.id, next.children, way === 'up' ? next.children.length : 0);
}

/**
 * The place a section dropped on another takes: before it, after it, or
 * last inside it. Null where it can't go: into itself, somewhere that does
 * not hold its kind, or too deep.
 */
export function placeToDrop(
	tree: SectionNode[],
	id: string,
	onto: string,
	where: 'before' | 'after' | 'inside'
): Place | null {
	const moving = find(tree, id);
	const target = find(tree, onto);
	if (!moving || !target || onto === id || target.above.includes(moving.node)) return null;
	const { kind } = moving.node.section;
	const parent = where === 'inside' ? target.node : (target.above.at(-1) ?? null);
	if (!mayHold(parent?.section.kind ?? null, kind)) return null;
	if ((parent?.depth ?? 0) + levels(moving.node) > MAX_DEPTH) return null;
	if (where === 'inside') {
		const inside = target.node.children.filter((n) => n !== moving.node);
		return placeAt(onto, inside, inside.length);
	}
	const others = target.siblings.filter((n) => n !== moving.node);
	const at = others.indexOf(target.node) + (where === 'after' ? 1 : 0);
	return placeAt(parent?.section.id ?? null, others, at);
}
