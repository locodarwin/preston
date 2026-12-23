import { describe, expect, it } from 'vitest';
import { linksIn, linkTarget } from './links';

const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('links', () => {
	it('reads the app’s addresses as the server does', () => {
		// server/internal/syncer/links_test.go holds the same.
		for (const href of [
			`/pages?page=${id}`,
			`/projects/${id}?page=${id}`,
			`/unfiled?page=${id}#later`,
			`/?page=${id}`
		])
			expect(linkTarget(href), href).toEqual({ kind: 'page', id });
		expect(
			linkTarget(`https://preston.example.com/pages?page=${id}`, 'https://preston.example.com')
		).toEqual({ kind: 'page', id });
		expect(linkTarget('/pages?page=not-an-id')).toBeNull();
		expect(linkTarget(`/files?file=${id}`)).toBeNull();
		expect(linkTarget(`/projects/${id}`)).toBeNull();
		expect(linkTarget('https://example.com')).toBeNull();
		expect(linkTarget('mailto:someone@example.com')).toBeNull();
	});

	it('takes no address of another site for one of the app’s, however it is written', () => {
		// A comment's reference shows the page's name: one that led elsewhere
		// would show a real name on the way to anywhere.
		const here = 'https://preston.example.com';
		for (const href of [
			`https://evil.example/pages?page=${id}`,
			`//evil.example/pages?page=${id}`,
			`/\\evil.example/?page=${id}`,
			`/\t/evil.example/?page=${id}`,
			`http://preston.example.com.evil.example/pages?page=${id}`
		]) {
			expect(linkTarget(href, here), href).toBeNull();
		}
	});

	it('finds what a document links to, once each', () => {
		const other = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
		expect(
			linksIn(
				`See [a](/pages?page=${id}), [b](/pages?page=${id}) and [c](/unfiled?page=${other}), not [d](https://example.com) or ?page=${other} as text.`
			)
		).toEqual([id, other]);
	});
});
