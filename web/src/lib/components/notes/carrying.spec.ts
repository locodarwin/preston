import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '../../sync/entities';
import { Carrying, type Load } from './carrying.svelte';

const note = { id: 'n', title: 'Roof' } as Note;
let page: EventTarget;
/** The place under the pointer, as its row says it. */
let under: string | undefined;

beforeEach(() => {
	page = new EventTarget();
	under = undefined;
	vi.stubGlobal('window', page);
	vi.stubGlobal('document', {
		elementFromPoint: () => ({
			closest: () => (under === undefined ? null : { dataset: { notePlace: under } })
		})
	});
});
afterEach(() => vi.unstubAllGlobals());

function lifted() {
	const c = new Carrying();
	const drop = vi.fn();
	const load: Load = {
		one: note,
		notes: [note],
		name: (p) => p ?? 'Unfiled',
		why: (p) => (p === 'read-only' ? 'No' : null),
		drop
	};
	c.lift(load);
	return { c, drop };
}
const escape = () =>
	Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }) as KeyboardEvent;

describe('notes dragged to the left pane', () => {
	it('land on the place under the pointer, Unfiled too', () => {
		const { c, drop } = lifted();
		under = 'garden';
		expect(c.moved(1, 1)).toBe(true);
		expect(c.place('garden')['data-landing']).toBe('here');
		expect(c.place('house')['data-landing']).toBeUndefined();
		expect(c.drop()).toBe(true);
		expect(drop).toHaveBeenCalledExactlyOnceWith('garden');
		expect(c.load).toBeNull();

		const other = lifted();
		under = 'unfiled';
		other.c.moved(1, 1);
		other.c.drop();
		expect(other.drop).toHaveBeenCalledExactlyOnceWith(null);
	});

	it('are not taken by a place that says why not, nor by none', () => {
		const { c, drop } = lifted();
		expect(c.place('read-only')['data-landing']).toBe('no');
		under = 'read-only';
		c.moved(1, 1);
		// It was let go on a place, so nothing in the list gets it either.
		expect(c.drop()).toBe(true);
		const other = lifted();
		under = undefined;
		expect(other.c.moved(1, 1)).toBe(false);
		expect(other.c.drop()).toBe(false);
		expect(drop).not.toHaveBeenCalled();
		expect(other.drop).not.toHaveBeenCalled();
		expect(other.c.place('read-only')['data-landing']).toBeUndefined();
	});

	it('are let go by Escape, which does nothing else, and by a pointer nobody heard', () => {
		const { c, drop } = lifted();
		const heard = vi.fn();
		page.addEventListener('keydown', heard);
		under = 'garden';
		c.moved(1, 1);
		const e = escape();
		page.dispatchEvent(e);
		expect([e.defaultPrevented, heard.mock.calls.length, c.load]).toEqual([true, 0, null]);
		expect(c.drop()).toBe(false);
		// Not in the way once it is over.
		page.dispatchEvent(escape());
		expect(heard).toHaveBeenCalledOnce();

		const other = lifted();
		other.c.moved(1, 1);
		page.dispatchEvent(new Event('pointerup'));
		expect(other.c.load).toBeNull();
		expect(drop).not.toHaveBeenCalled();
		expect(other.drop).not.toHaveBeenCalled();
	});

	it('land where the left pane has scrolled to under a pointer that is still', () => {
		const { c, drop } = lifted();
		under = 'garden';
		c.moved(1, 1);
		under = 'house';
		page.dispatchEvent(new Event('scroll'));
		c.drop();
		expect(drop).toHaveBeenCalledExactlyOnceWith('house');
	});
});
