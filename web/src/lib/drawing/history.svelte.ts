// A drawing's history while it is edited: each step is one action (a move of several shapes, a
// new arrow), undone and done again as a whole. A step holds only what it changed, so undoing
// it leaves alone what someone else has done to the same shapes since.
import type { DrawingHost, Edit, Fields, StyleChange } from './host';
import type { Shape } from './model';

export interface Change {
	before: Edit;
	after: Edit;
}

export const made = (shape: Shape): Change => ({
	before: { id: shape.id, gone: true },
	after: { id: shape.id, shape }
});
export const removed = (id: string): Change => ({
	before: { id, gone: false },
	after: { id, gone: true }
});

const FIELDS = ['points', 'text', 'fromId', 'toId', 'imageId', 'sortKey'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const round = (n: number) => Math.round(n * 10) / 10 + 0;
const boxed = (s: Shape) => ({
	x: round(s.box.x),
	y: round(s.box.y),
	w: round(s.box.w),
	h: round(s.box.h)
});

/** What differs between two versions of a shape, or null. */
export function changed(before: Shape, after: Shape): Change | null {
	const was: Fields = {};
	const now: Fields = {};
	const [a, b] = [boxed(before), boxed(after)];
	if (!same(a, b)) [was.box, now.box] = [a, b];
	for (const k of FIELDS)
		if (!same(before[k], after[k])) {
			Object.assign(was, { [k]: before[k] });
			Object.assign(now, { [k]: after[k] });
		}
	const [style0, style1] = [before.style, after.style] as Record<string, unknown>[];
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain: local to this
	for (const k of new Set([...Object.keys(style0), ...Object.keys(style1)]))
		if (!same(style0[k], style1[k])) {
			((was.style ??= {}) as Record<string, unknown>)[k] = style0[k] ?? null;
			((now.style ??= {}) as Record<string, unknown>)[k] = style1[k] ?? null;
		}
	if (!Object.keys(now).length) return null;
	const { id } = after;
	if (now.text === undefined) return { before: { id, set: was }, after: { id, set: now } };
	return {
		before: { id, set: was, from: after.text },
		after: { id, set: now, from: before.text }
	};
}

/** A style with a change made to it. What the change doesn't name stays, known here or not. */
export function restyled<T extends object>(style: T, change: StyleChange): T {
	const next = { ...style } as Record<string, unknown>;
	for (const [k, v] of Object.entries(change)) {
		if (v === null || v === undefined) delete next[k];
		else next[k] = v;
	}
	return next as T;
}

export class History {
	#done: Change[][] = [];
	#undone: Change[][] = [];
	canUndo = $state(false);
	canRedo = $state(false);
	/** Whether anything was changed since the editor opened. */
	changed = $state(false);
	#host: Pick<DrawingHost, 'write'>;

	constructor(host: Pick<DrawingHost, 'write'>) {
		this.#host = host;
	}

	async apply(changes: Change[]) {
		if (!changes.length) return;
		this.note(changes);
		await this.#host.write(changes.map((c) => c.after));
	}

	/** Saves a change that goes on, as words being typed do. note() makes one step of all of it. */
	keep(change: Change | null) {
		if (!change) return;
		this.changed = true;
		void this.#host.write([change.after]);
	}

	/** Adds a step for changes that are saved. */
	note(changes: Change[]) {
		if (!changes.length) return;
		this.#done.push(changes);
		if (this.#done.length > 100) this.#done.shift();
		this.#undone = [];
		this.#update();
		this.changed = true;
	}

	async undo(): Promise<boolean> {
		const step = this.#done.pop();
		if (!step) return false;
		this.#undone.push(step);
		this.#update();
		await this.#host.write([...step].reverse().map((c) => c.before));
		return true;
	}

	async redo(): Promise<boolean> {
		const step = this.#undone.pop();
		if (!step) return false;
		this.#done.push(step);
		this.#update();
		await this.#host.write(step.map((c) => c.after));
		return true;
	}

	#update() {
		this.changed = true;
		this.canUndo = this.#done.length > 0;
		this.canRedo = this.#undone.length > 0;
	}
}
