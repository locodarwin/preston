import { describe, expect, it } from 'vitest';
import { linksIn, linkTarget } from './links';

const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('links', () => {
	it('reads the app’s addresses as the server does', () => {
		// server/internal/syncer/links_test.go holds the same.
		for (const href of [
			`/notes?note=${id}`,
			`/subnotebooks/${id}?note=${id}`,
			`/unfiled?note=${id}#later`,
			`/?note=${id}`
		])
			expect(linkTarget(href), href).toEqual({ kind: 'note', id });
		expect(
			linkTarget(`https://preston.example.com/notes?note=${id}`, 'https://preston.example.com')
		).toEqual({ kind: 'note', id });
		expect(linkTarget('/notes?note=not-an-id')).toBeNull();
		expect(linkTarget(`/files?file=${id}`)).toBeNull();
		expect(linkTarget(`/subnotebooks/${id}`)).toBeNull();
		expect(linkTarget('https://example.com')).toBeNull();
		expect(linkTarget('mailto:someone@example.com')).toBeNull();
	});

	it('takes no address of another site for one of the app’s, however it is written', () => {
		// A comment's reference shows the note's name: one that led elsewhere
		// would show a real name on the way to anywhere.
		const here = 'https://preston.example.com';
		for (const href of [
			`https://evil.example/notes?note=${id}`,
			`//evil.example/notes?note=${id}`,
			`/\\evil.example/?note=${id}`,
			`/\t/evil.example/?note=${id}`,
			`http://preston.example.com.evil.example/notes?note=${id}`
		]) {
			expect(linkTarget(href, here), href).toBeNull();
		}
	});

	it('finds what a document links to, once each', () => {
		const other = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
		expect(
			linksIn(
				`See [a](/notes?note=${id}), [b](/notes?note=${id}) and [c](/unfiled?note=${other}), not [d](https://example.com) or ?note=${other} as text.`
			)
		).toEqual([id, other]);
	});
});
