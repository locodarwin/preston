import { describe, expect, it } from 'vitest';
import { landing, missing, placeFor, placeOf, type Holds } from './places';

const holds = (ids: string[]): Holds => {
	const has = (id: string) => ids.includes(id);
	return { project: has, series: has, section: has, page: has };
};
const here = holds(['p1', 'p2', 's1', 'c1', 'pg1']);
const at = (address: string) => new URL(address, 'https://preston.example.com');

describe('places', () => {
	it('counts a library’s content as a place, and Settings and Help as none', () => {
		for (const path of ['/', '/archive', '/trash'])
			expect(placeOf(path), path).toEqual({ kind: 'list' });
		expect(placeOf('/projects/p1')).toEqual({ kind: 'project', id: 'p1' });
		expect(placeOf('/series/s1')).toEqual({ kind: 'series', id: 's1' });
		for (const path of ['/settings', '/settings/profile', '/help', '/help/trash', '/api/docs'])
			expect(placeOf(path), path).toBeNull();
	});

	it('remembers a place with its query, only what the library holds', () => {
		expect(placeFor(at('/projects/p1?tab=bible&page=pg1'), here)).toBe(
			'/projects/p1?tab=bible&page=pg1'
		);
		expect(placeFor(at('/projects/p1?section=c1'), here)).toBe('/projects/p1?section=c1');
		// A section or page of somewhere else goes; a link's library and notification too.
		expect(placeFor(at('/projects/p1?section=c9'), here)).toBe('/projects/p1');
		expect(placeFor(at('/projects/p1?page=pg9'), here)).toBe('/projects/p1');
		expect(placeFor(at('/projects/p1?ws=w1&n=n1&section=c1'), here)).toBe(
			'/projects/p1?section=c1'
		);
		// Another library's project or series is no place here.
		expect(placeFor(at('/projects/p9'), here)).toBeNull();
		expect(placeFor(at('/series/s9'), here)).toBeNull();
		expect(placeFor(at('/settings/profile'), here)).toBeNull();
	});

	it("lands on the place remembered, else the library's first page", () => {
		expect(landing('/projects/p1?section=c1', here)).toBe('/projects/p1?section=c1');
		expect(landing('/series/s1', here)).toBe('/series/s1');
		// What it showed has gone: a section leaves the place as it was, a project the place.
		expect(landing('/projects/p1?section=c9', here)).toBe('/projects/p1');
		expect(landing('/projects/p9', here)).toBe('/');
		expect(landing(null, here)).toBe('/');
	});

	it('says what a link wants that the library in view lacks', () => {
		expect(missing(at('/projects/p9'), here)).toEqual({ kind: 'project', id: 'p9' });
		expect(missing(at('/series/s9?section=c1'), here)).toEqual({ kind: 'series', id: 's9' });
		expect(missing(at('/projects/p1?section=c9'), here)).toEqual({ kind: 'section', id: 'c9' });
		expect(missing(at('/projects/p1?section=c1'), here)).toBeNull();
		expect(missing(at('/settings/profile'), here)).toBeNull();
	});
});
