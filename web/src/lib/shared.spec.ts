import { expect, it } from 'vitest';
import { givenIn } from './shared';

const given = (o: Record<string, string>) => givenIn(new URLSearchParams(o));

it('makes a title and a text of what is shared', () => {
	expect(given({ title: 'Bread', text: 'Good', url: 'https://example.org' })).toEqual({
		title: 'Bread',
		text: 'Good\nhttps://example.org'
	});
	expect(given({ text: 'Look: https://example.org', url: 'https://example.org' })).toEqual({
		title: '',
		text: 'Look: https://example.org'
	});
	expect(given({ title: 'Bread', text: 'Bread', url: 'https://example.org' })).toEqual({
		title: 'Bread',
		text: 'https://example.org'
	});
	expect(given({ title: ' ', text: '' })).toBeNull();
	expect(given({ title: 'a\r\nb', text: 'c\r\nd' })).toEqual({ title: 'a b', text: 'c\nd' });
});
