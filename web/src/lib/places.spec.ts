import { describe, expect, it } from 'vitest';
import { landing, missing, placeFor, placeOf, type Holds } from './places';

const holds = (ids: string[]): Holds => {
	const has = (id: string) => ids.includes(id);
	return { project: has, page: has };
};
const here = holds(['p1', 'p2', 'pg1']);
const at = (address: string) => new URL(address, 'https://preston.example.com');

describe('places', () => {
	it('counts a library’s content as a place, and Settings and Help as none', () => {
		for (const path of ['/', '/unfiled', '/files', '/archive', '/trash'])
			expect(placeOf(path), path).toEqual({ kind: 'list' });
		expect(placeOf('/projects/p1')).toEqual({ kind: 'project', id: 'p1' });
		for (const path of ['/settings', '/settings/profile', '/help', '/help/trash', '/api/docs'])
			expect(placeOf(path), path).toBeNull();
	});

	it('remembers a place with its query, only what the library holds', () => {
		expect(placeFor(at('/projects/p1?tab=files&folder=f1'), here)).toBe(
			'/projects/p1?tab=files&folder=f1'
		);
		expect(placeFor(at('/projects/p1?page=pg1'), here)).toBe('/projects/p1?page=pg1');
		expect(placeFor(at('/unfiled?page=pg1'), here)).toBe('/unfiled?page=pg1');
		// A page of somewhere else goes; a link's library and notification too.
		expect(placeFor(at('/projects/p1?page=pg9'), here)).toBe('/projects/p1');
		expect(placeFor(at('/unfiled?page=pg9'), here)).toBe('/unfiled');
		expect(placeFor(at('/projects/p1?ws=w1&n=n1&page=pg1'), here)).toBe('/projects/p1?page=pg1');
		// Another library's project is no place here.
		expect(placeFor(at('/projects/p9'), here)).toBeNull();
		expect(placeFor(at('/settings/profile'), here)).toBeNull();
	});

	it("lands on the place remembered, else the library's first page", () => {
		expect(landing('/projects/p1?page=pg1', here)).toBe('/projects/p1?page=pg1');
		expect(landing('/unfiled', here)).toBe('/unfiled');
		// What it showed has gone: a page leaves the place as it was, a project the place.
		expect(landing('/projects/p1?page=pg9', here)).toBe('/projects/p1');
		expect(landing('/projects/p9', here)).toBe('/');
		expect(landing(null, here)).toBe('/');
	});

	it('says what a link wants that the library in view lacks', () => {
		expect(missing(at('/projects/p9'), here)).toEqual({ kind: 'project', id: 'p9' });
		// The page is what a link is to, wherever the page has gone since.
		expect(missing(at('/projects/p9?page=pg9'), here)).toEqual({ kind: 'page', id: 'pg9' });
		expect(missing(at('/projects/p1?page=pg9'), here)).toEqual({ kind: 'page', id: 'pg9' });
		expect(missing(at('/pages?page=pg9'), here)).toEqual({ kind: 'page', id: 'pg9' });
		expect(missing(at('/projects/p1?page=pg1'), here)).toBeNull();
		expect(missing(at('/settings/profile'), here)).toBeNull();
	});
});
