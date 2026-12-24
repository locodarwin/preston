import { describe, expect, it } from 'vitest';
import { ALL, UNFILED, has, reachBody, reachOf, toggled, type Place } from './agentPlaces';

const names: Record<string, string> = { a: 'House', b: 'Garden', c: 'Trips' };
const nameOf = (id: string) => names[id] ?? 'A notebook you left';
const at = (notebookId: string, place = ALL): Place => ({ notebookId, place });

describe('toggled', () => {
	it('puts a place in and takes it out', () => {
		const one = toggled([], 'a', UNFILED, true);
		expect(has(one, 'a', UNFILED)).toBe(true);
		expect(toggled(one, 'a', UNFILED, false)).toEqual([]);
	});
	it('has the whole of a notebook take the place of its parts', () => {
		expect(toggled([at('a', 'x'), at('b', 'y')], 'a', ALL, true)).toEqual([at('b', 'y'), at('a')]);
	});
});

describe('reachOf', () => {
	const cases: [Place[] | null, string, string][] = [
		[null, 'All your notebooks', ''],
		[[], 'Nothing', ''],
		[[at('a')], 'House', ''],
		[[at('a'), at('b'), at('c')], '3 notebooks', 'Garden, House, Trips'],
		[[at('a', 'x')], '1 place in House', ''],
		[[at('a'), at('b', 'x'), at('b', 'y')], 'House and 2 places in Garden', ''],
		[[at('a', 'x'), at('gone', 'y')], '2 places', 'A notebook you left, House']
	];
	it.each(cases)('%j is %s', (value, text, title) => {
		expect(reachOf(value, nameOf)).toEqual({ text, title });
	});
});

it('sends whole notebooks and places apart, and all of them as nothing', () => {
	expect(reachBody(null)).toEqual({ notebookIds: [], places: [] });
	expect(reachBody([at('a'), at('b', 'x')])).toEqual({
		notebookIds: ['a'],
		places: [at('b', 'x')]
	});
});
