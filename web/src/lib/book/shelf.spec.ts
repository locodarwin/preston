import { describe, expect, it } from 'vitest';
import type { Project, Series } from '../sync/entities';
import { countLabel, coverColor, inSeriesOrder, nextColor, shelve } from './shelf';

const project = (id: string, over: Partial<Project> = {}): Project => ({
	id,
	name: id,
	subtitle: '',
	authorName: '',
	type: 'novel',
	status: 'drafting',
	language: 'en-US',
	description: '',
	color: 'blue',
	seriesId: null,
	seriesNumber: '',
	sortKey: id,
	archivedAt: null,
	deletedAt: null,
	...over
});
const tides: Series = { id: 'se', name: 'Tides', description: '', sortKey: 'a0', deletedAt: null };
const ids = (list: Project[]) => list.map((p) => p.id);

describe('shelve', () => {
	it('puts a book in its series, or on its own, and scripts in a list', () => {
		const shelf = shelve(
			[
				project('b', { seriesId: 'se', seriesNumber: '2' }),
				project('a', { seriesId: 'se', seriesNumber: '1' }),
				project('alone'),
				project('play', { type: 'stage_play' }),
				project('comic', { type: 'comic', seriesId: 'se', seriesNumber: '3' })
			],
			[tides]
		);
		expect(shelf.series.map((s) => ids(s.projects))).toEqual([['a', 'b', 'comic']]);
		expect(ids(shelf.standalone)).toEqual(['alone']);
		expect(ids(shelf.scripts)).toEqual(['play']);
	});

	it('shows a book on its own when its series is gone, and a series with no books', () => {
		expect(ids(shelve([project('a', { seriesId: 'gone' })], []).standalone)).toEqual(['a']);
		expect(shelve([], [tides]).series).toEqual([{ series: tides, projects: [] }]);
	});
});

it('orders by number as numbers, and keeps the order given among equals', () => {
	const at = (id: string, seriesNumber: string) => project(id, { seriesNumber });
	expect(
		ids(
			inSeriesOrder([at('x', ''), at('ten', '10'), at('half', '2.5'), at('two', '2'), at('y', '')])
		)
	).toEqual(['two', 'half', 'ten', 'x', 'y']);
});

it('gives a new project the color used least', () => {
	expect(nextColor([])).toBe('blue');
	expect(nextColor(['blue', 'red', 'blue'])).toBe('green');
	expect(coverColor('mauve')).toBe('blue');
	expect(coverColor('teal')).toBe('teal');
});

it('counts books, or projects when some are not books', () => {
	expect(countLabel([project('a')])).toBe('1 book');
	expect(countLabel([project('a'), project('b', { type: 'essay' })])).toBe('2 projects');
});
