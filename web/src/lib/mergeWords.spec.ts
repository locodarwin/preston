import { expect, it } from 'vitest';
import { madeFrom, mergeWords, placeIn, showIn, type Stretch } from './mergeWords';

it.each([
	['Harbor', 'Harbor plans', 'Harbor', 'Harbor plans'],
	['Harbor', 'Harbor', 'Harbor map', 'Harbor map'],
	['Harbor', 'Harbor plans', 'Old Harbor', 'Old Harbor plans'],
	['Harbor', 'Harbor plans', 'Harbor map', 'Harbor map plans'],
	['Shed', 'Barn', 'Kitchen', 'Kitchen Barn'],
	['Shed', 'Barn', 'The Shed', 'The Barn'],
	['Harb', 'Harbor', 'Harb plans', 'Harbor plans'],
	['Shed', '', 'Kitchen', 'Kitchen'],
	['', 'Barn', 'Barn door', 'Barn door'],
	['', 'one', 'two', 'two one'],
	['low tide at noon', 'low tide at six', 'high tide at noon', 'high tide at six'],
	['one two three', 'one three', 'one two three four', 'one three four']
])('of %j, %j here and %j elsewhere make %j', (before, mine, theirs, both) => {
	expect(mergeWords(before, mine, theirs)).toBe(both);
});

it.each([
	['Harbor tall', 'Harbor tall ships', 'Harbor tall deep', [6, 11], 'Harbor tall ships deep'],
	['Harbor tall', 'Harbor tall ships', 'Harbor tall deep', undefined, 'Harbor tall deep ships'],
	[
		'Harbor in plans',
		'Harbor in tplans',
		'Harbor in tall plans',
		[7, 10],
		'Harbor in t tall plans'
	],
	['Harbor plans', 'Harbor tplans', 'Harbor dplans', [0, 0], 'Harbor d tplans'],
	['mud', 'muddy', '', undefined, 'muddy'],
	['Dry.', 'Dry, sandy.', 'Dry. Sun.', undefined, 'Dry, sandy. Sun.'],
	['red reds', 'red', 'red 🙂s', [0, 3], 'red 🙂s']
] as [string, string, string, Stretch | undefined, string][])(
	'of %j, %j here and %j elsewhere, with %j typed here, make %j',
	(before, mine, theirs, own, both) => {
		expect(mergeWords(before, mine, theirs, own)).toBe(both);
	}
);

it('has every word that either wrote, once', () => {
	let seed = 7;
	const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	for (let run = 0; run < 2000; run++) {
		const before = Array.from({ length: next(8) }, (_, i) => `w${i}`);
		const change = (who: string) => {
			const words = [...before];
			for (let i = 0; i < 1 + next(3); i++)
				words.splice(next(words.length + 1), next(3), `${who}${i}`);
			return words;
		};
		const [mine, theirs] = [change('m'), change('t')];
		const both = mergeWords(before.join(' '), mine.join(' '), theirs.join(' '));
		const got = both.split(/\s+/).filter(Boolean);
		const want = [
			...before.filter((w) => mine.includes(w) && theirs.includes(w)),
			...[...mine, ...theirs].filter((w) => !before.includes(w))
		];
		expect(got.sort(), `${before} | ${mine} | ${theirs} | ${both}`).toEqual(want.sort());
	}
});

it.each([
	['Harbor plans', 'Old Harbor plans', 6, 10],
	['Harbor plans', 'Harbor plans', 6, 6],
	['Harbor', 'Harbor map', 6, 6],
	['Harb', 'Harbor', 4, 6],
	['Harbor plans', 'plans', 9, 2],
	['Harbor plans', 'Barn', 9, 4],
	['one two three', 'one three', 13, 9],
	['', 'Barn', 0, 0]
])('has the cursor where it was: %j to %j, %i to %i', (before, after, at, then) => {
	expect(placeIn(before, after, at)).toBe(then);
});

/** As much of a text field as showIn asks for, with the cursor in it. */
function fieldWith(value: string, at = value.length) {
	const field = {
		value,
		selectionStart: at,
		selectionEnd: at,
		selectionDirection: 'none',
		scrollTop: 0,
		scrollLeft: 0,
		ownerDocument: { activeElement: null as unknown },
		setSelectionRange(start: number, end: number) {
			[field.selectionStart, field.selectionEnd] = [start, end];
		}
	};
	field.ownerDocument.activeElement = field;
	const show = (text: string) => showIn(field as unknown as HTMLInputElement, text);
	return { field, show };
}

it('has the cursor where it was once words that went for a moment are back', () => {
	const { field, show } = fieldWith('Mast of the ship, tall');
	show('Mast');
	expect(field.selectionStart).toBe(4);
	show('Mast of the ship, tall');
	expect(field.selectionStart).toBe(22);
	show('Mast');
	show('Old mast');
	show('Old Mast of the ship, tall');
	expect(field.selectionStart).toBe(26);
});

it('goes by where the cursor was put since', () => {
	const { field, show } = fieldWith('Mast of the ship, tall');
	show('Mast');
	field.setSelectionRange(0, 0);
	show('Mast of the ship, tall');
	expect(field.selectionStart).toBe(0);
});

it.each([
	// Written without a word of what was typed since.
	[['Harbor', 'Harbor pl', 'Harbor plans'], 'Old Harbor', 0],
	// By someone who had some of it, or all.
	[['Harbor', 'Harbor plans', 'Harbor plans and'], 'Old Harbor plans', 1],
	[['Harbor', 'Harbor plans', 'Harbor plans and'], 'Harbor plans and boats', 2],
	// Nothing says, so all that was typed counts as new.
	[['Harbor', 'Harbor plans'], 'Kitchen', 0],
	[['', 'One'], 'Two', 0],
	// With everyday words in both, which say nothing of it.
	[['The harbor', 'The harbor and', 'The harbor and the sea'], 'The harbor and the old boat', 1],
	[
		[
			'The girl was not there.',
			'The girl was not there. The wind was in',
			'The girl was not there. The wind was in the trees and the road was dark.'
		],
		'He put it in the boat and the tide was out and the sun was in the west. The girl was not there.',
		0
	],
	[
		['海は青い。', '海は青い。船が港に', '海は青い。船が港にある。'],
		'海は青い。山がとても高いので、雪がある。',
		0
	]
])('of %j, %j was made from %i', (texts, text, at) => {
	expect(madeFrom(texts, text)).toBe(at);
});
