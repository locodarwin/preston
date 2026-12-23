import { describe, expect, it } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';
import type { Note } from '../../sync/entities';
import { between, Picking, treeOrder } from './picking.svelte';

const note = (id: string, parentId: string | null = null) => ({ id, parentId }) as Note;
const ids = (notes: Note[]) => notes.map((p) => p.id);

/** A list of notes that can change, picked in. */
function picking(...first: Note[]) {
	const held = new SvelteMap([['notes', first]]);
	const said: number[] = [];
	const p = new Picking(
		() => held.get('notes')!,
		(n) => said.push(n)
	);
	return { p, said, set: (next: Note[]) => held.set('notes', next) };
}
const five = ['a', 'b', 'c', 'd', 'e'];

describe('picking notes', () => {
	it('picks and unpicks one, and says how many are', () => {
		const { p, said } = picking(...five.map((id) => note(id)));
		expect(p.on).toBe(false);
		p.set('c', true, five);
		p.set('a', true, five);
		expect(ids(p.picked)).toEqual(['a', 'c']);
		expect([p.has('a'), p.has('b'), p.on]).toEqual([true, false, true]);
		p.set('a', false, five);
		expect(ids(p.picked)).toEqual(['c']);
		expect(said).toEqual([1, 2, 1]);
	});

	it('picks a range from the last one, either way, and takes one back', () => {
		const { p } = picking(...five.map((id) => note(id)));
		p.set('d', true, five);
		p.set('b', true, five, true);
		expect(ids(p.picked)).toEqual(['b', 'c', 'd']);
		p.set('e', true, five, true);
		expect(ids(p.picked)).toEqual(['b', 'c', 'd', 'e']);
		p.set('c', false, five, true);
		expect(ids(p.picked)).toEqual(['b']);
	});

	it('takes only what is shown into a range, and the one alone with no start', () => {
		expect(between(['a', 'c'], 'a', 'c')).toEqual(['a', 'c']);
		expect(between(five, null, 'b')).toEqual(['b']);
		// The start is folded away now.
		expect(between(five, 'x', 'b')).toEqual(['b']);
	});

	it('lets go of what is gone, and picks it no more if it comes back later', () => {
		const { p, set } = picking(...five.map((id) => note(id)));
		p.all();
		expect(p.picked).toHaveLength(5);
		set([note('a'), note('b')]);
		expect(ids(p.picked)).toEqual(['a', 'b']);
		p.set('a', false, ['a', 'b']);
		set(five.map((id) => note(id)));
		expect(ids(p.picked)).toEqual(['b']);
	});

	it('clears, and leaves off picking by the row', () => {
		const { p } = picking(note('a'));
		expect(p.clear()).toBe(false);
		p.byRow = true;
		expect(p.on).toBe(true);
		p.all();
		expect(p.clear()).toBe(true);
		expect([p.on, p.byRow, p.picked.length]).toEqual([false, false, 0]);
	});
});

it('goes through a tree as it is shown, with what is folded away, and each once', () => {
	const notes = [
		note('b1', 'b'),
		note('a'),
		note('b'),
		note('b2', 'b'),
		note('b1x', 'b1'),
		note('c')
	];
	expect(ids(treeOrder(notes))).toEqual(['a', 'b', 'b1', 'b1x', 'b2', 'c']);
	// Two that two devices put under each other are at no top.
	expect(ids(treeOrder([note('x', 'y'), note('y', 'x'), note('z')]))).toEqual(['z', 'x', 'y']);
});
