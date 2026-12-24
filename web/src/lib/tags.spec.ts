import { describe, expect, it } from 'vitest';
import vectors from '../../../shared/tag-vectors.json';
import {
	cleanTag,
	countTags,
	hasTag,
	inTree,
	isInside,
	isTag,
	listTags,
	MAX_TAG,
	sameTag,
	tagsChangedTo,
	renamedIn
} from './tags';

describe('what the server holds tags to', () => {
	it.each(vectors.same)('%s and %s are one tag', (a, b) => expect(sameTag(a, b)).toBe(true));
	it.each(vectors.differ)('%s and %s are two', (a, b) => expect(sameTag(a, b)).toBe(false));
	it.each(vectors.allowed)('%s is a tag', (tag) => expect(isTag(tag)).toBe(true));
	it.each(vectors.refused)('"%s" is none', (tag) => expect(isTag(tag)).toBe(false));
	it.each(vectors.change)('a change: $what', ({ tags, from, to, want }) =>
		expect(tagsChangedTo(tags, from, to)).toEqual(want)
	);
	it('a tag has at most 100 characters, however they are kept', () => {
		expect(isTag('𐐨'.repeat(MAX_TAG))).toBe(true);
		expect(isTag('a'.repeat(MAX_TAG + 1))).toBe(false);
	});
});

describe('what someone types', () => {
	it.each([
		['#house', 'house'],
		['  two  words ', 'two-words'],
		['House / Roof', 'House/Roof'],
		['/house//roof/', 'house/roof'],
		['what?!', 'what'],
		['Dr. Müller, Köln', 'Dr-Müller-Köln'],
		['e\u0301te\u0301', 'été'],
		['# ', ''],
		['/', ''],
		['🏠', '']
	])('"%s" becomes "%s"', (typed, tag) => expect(cleanTag(typed)).toBe(tag));

	it('whatever it is, what is left is a tag or nothing', () => {
		for (const typed of [
			...vectors.refused,
			'x'.repeat(300),
			`${'x'.repeat(99)}/y`,
			'𐐨 '.repeat(90)
		])
			expect(cleanTag(typed) === '' || isTag(cleanTag(typed)), typed).toBe(true);
	});
});

it('house/roof is in house, and houses is not', () => {
	expect(isInside('House/roof', 'house')).toBe(true);
	expect(isInside('house', 'house')).toBe(true);
	expect(isInside('houses', 'house')).toBe(false);
	expect(isInside('house', 'house/roof')).toBe(false);
	expect(hasTag(['House'], 'house')).toBe(true);
});

it('counts each note once for a tag and those inside it, as the first writes it', () => {
	const tags = countTags([
		{ tags: ['House/Roof', 'plan'] },
		{ tags: ['house', 'HOUSE/roof', 'house/cellar'] },
		{ tags: ['House-2', 'plan10', 'plan9'] }
	]);
	expect(inTree(tags.values()).map((t) => [t.tag, t.notes, t.own])).toEqual([
		['House', 2, 1],
		['house/cellar', 1, 1],
		['House/Roof', 2, 2],
		['House-2', 1, 1],
		['plan', 1, 1],
		['plan9', 1, 1],
		['plan10', 1, 1]
	]);
});

it('says tags in a sentence', () => {
	expect(listTags(['a'])).toBe('#a');
	expect(listTags(['a', 'b'])).toBe('#a and #b');
	expect(listTags(['a', 'b', 'c'])).toBe('#a, #b and #c');
});

describe('renamedIn', () => {
	it('tells a rename or a merge from tags put on and taken off', () => {
		expect(renamedIn(['a', 'house'], ['a', 'home'])).toEqual({ from: 'house', to: 'home' });
		expect(renamedIn(['house', 'house/roof'], ['home', 'home/roof'])).toEqual({
			from: 'house',
			to: 'home'
		});
		expect(renamedIn(['house/roof', 'house/wall'], ['home/roof', 'home/wall'])).toEqual({
			from: 'house',
			to: 'home'
		});
		expect(renamedIn(['a'], ['a', 'b'])).toBeNull();
		expect(renamedIn(['a', 'b'], ['a'])).toBeNull();
		expect(renamedIn(['a', 'b'], ['a', 'c', 'd'])).toBeNull();
		expect(renamedIn([], ['a'])).toBeNull();
	});
});
