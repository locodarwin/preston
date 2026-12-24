import { describe, expect, it } from 'vitest';
import { countTags } from './tags';
import { findTags } from './tagSearch';

describe('findTags', () => {
	const tags = countTags([
		{ tags: ['οδός', 'ışık', 'İstanbul', 'Café'] },
		{ tags: ['cards', 'scarf'] },
		{ tags: ['scarf'] }
	]);
	const found = (query: string) => findTags(tags, query).map((t) => t.title);

	it.each(['οδός', 'ΟΔΌΣ', 'ışık', 'IŞIK', 'İstanbul', 'istanbul', '#café'])('finds %s', (query) =>
		expect(found(query)).toHaveLength(1)
	);
	it('puts one that starts with it first, and finds nothing for a # alone', () => {
		expect(found('car')).toEqual(['#cards', '#scarf']);
		expect(findTags(tags, 'scarf')[0].hint).toBe('Tag, 2 notes');
		expect(found(' # ')).toEqual([]);
	});
});
