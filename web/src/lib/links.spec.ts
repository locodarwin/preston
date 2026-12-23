import { describe, expect, it } from 'vitest';
import { linksIn, linkTarget, sectionHref } from './links';

const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('links', () => {
	it('reads the app’s addresses as the server does', () => {
		// server/internal/syncer/links_test.go holds the same.
		expect(linkTarget(`/pages?page=${id}`)).toEqual({ kind: 'page', id });
		expect(linkTarget(`/projects/${id}?tab=bible&page=${id}`)).toEqual({ kind: 'page', id });
		expect(linkTarget(`/series/${id}?tab=notes&page=${id}`)).toEqual({ kind: 'page', id });
		expect(
			linkTarget(`https://preston.example.com/pages?page=${id}`, 'https://preston.example.com')
		).toEqual({
			kind: 'page',
			id
		});
		expect(linkTarget(sectionHref({ id, projectId: id }))).toEqual({ kind: 'section', id });
		expect(linkTarget(`/?section=${id}`)).toEqual({ kind: 'section', id });
		expect(linkTarget('/?section=not-an-id')).toBeNull();
		expect(linkTarget('/pages?page=not-an-id')).toBeNull();
		expect(linkTarget(`/settings?page=${id}`)).toBeNull();
		expect(linkTarget('https://example.com')).toBeNull();
		expect(linkTarget('mailto:someone@example.com')).toBeNull();
	});

	it('takes no address of another site for one of the app’s, however it is written', () => {
		// A comment's reference shows the page's title: one that led elsewhere
		// would show a real title on the way to anywhere.
		const here = 'https://preston.example.com';
		for (const href of [
			`https://evil.example/pages?page=${id}`,
			`//evil.example/pages?page=${id}`,
			`/\\evil.example/?section=${id}`,
			`/\t/evil.example/?section=${id}`,
			`http://preston.example.com.evil.example/pages?page=${id}`
		]) {
			expect(linkTarget(href, here), href).toBeNull();
		}
	});

	it('finds what a document links to, once each', () => {
		const other = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
		expect(
			linksIn(
				`See [a](/pages?page=${id}), [b](/pages?page=${id}) and [c](/?section=${other}), not [d](https://example.com) or ?section=${other} as text.`
			)
		).toEqual([id, other]);
	});
});
