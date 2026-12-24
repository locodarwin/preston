import { describe, expect, it } from 'vitest';
import { landing, missing, placeFor, placeOf, type Holds } from './places';

const holds = (ids: string[]): Holds => {
	const has = (id: string) => ids.includes(id);
	return { subnotebook: has, note: has };
};
const here = holds(['p1', 'p2', 'pg1']);
const at = (address: string) => new URL(address, 'https://preston.example.com');

describe('places', () => {
	it('counts a notebook’s content as a place, and Settings and Help as none', () => {
		for (const path of [
			'/',
			'/unfiled',
			'/files',
			'/archive',
			'/files/space',
			'/tidy',
			'/trash',
			'/tags',
			'/tags/house/roof'
		])
			expect(placeOf(path), path).toEqual({ kind: 'list' });
		expect(placeOf('/subnotebooks/p1')).toEqual({ kind: 'subnotebook', id: 'p1' });
		for (const path of ['/settings', '/settings/profile', '/help', '/help/trash', '/api/docs'])
			expect(placeOf(path), path).toBeNull();
	});

	it('remembers a place with its query, only what the notebook holds', () => {
		expect(placeFor(at('/subnotebooks/p1?tab=files&folder=f1'), here)).toBe(
			'/subnotebooks/p1?tab=files&folder=f1'
		);
		expect(placeFor(at('/subnotebooks/p1?note=pg1'), here)).toBe('/subnotebooks/p1?note=pg1');
		expect(placeFor(at('/unfiled?note=pg1'), here)).toBe('/unfiled?note=pg1');
		// A note of somewhere else goes; a link's notebook and notification too.
		expect(placeFor(at('/subnotebooks/p1?note=pg9'), here)).toBe('/subnotebooks/p1');
		expect(placeFor(at('/unfiled?note=pg9'), here)).toBe('/unfiled');
		expect(placeFor(at('/subnotebooks/p1?ws=w1&n=n1&note=pg1'), here)).toBe(
			'/subnotebooks/p1?note=pg1'
		);
		// Another notebook's subnotebook is no place here.
		expect(placeFor(at('/subnotebooks/p9'), here)).toBeNull();
		expect(placeFor(at('/settings/profile'), here)).toBeNull();
	});

	it("lands on the place remembered, else the notebook's first note", () => {
		expect(landing('/subnotebooks/p1?note=pg1', here)).toBe('/subnotebooks/p1?note=pg1');
		expect(landing('/unfiled', here)).toBe('/unfiled');
		// What it showed has gone: a note leaves the place as it was, a subnotebook the place.
		expect(landing('/subnotebooks/p1?note=pg9', here)).toBe('/subnotebooks/p1');
		expect(landing('/subnotebooks/p9', here)).toBe('/');
		expect(landing(null, here)).toBe('/');
	});

	it('says what a link wants that the notebook in view lacks', () => {
		expect(missing(at('/subnotebooks/p9'), here)).toEqual({ kind: 'subnotebook', id: 'p9' });
		// The note is what a link is to, wherever the note has gone since.
		expect(missing(at('/subnotebooks/p9?note=pg9'), here)).toEqual({ kind: 'note', id: 'pg9' });
		expect(missing(at('/subnotebooks/p1?note=pg9'), here)).toEqual({ kind: 'note', id: 'pg9' });
		expect(missing(at('/notes?note=pg9'), here)).toEqual({ kind: 'note', id: 'pg9' });
		expect(missing(at('/subnotebooks/p1?note=pg1'), here)).toBeNull();
		expect(missing(at('/settings/profile'), here)).toBeNull();
	});
});
