import { expect, it } from 'vitest';
import { findEmoji } from './emoji';
import { askedEmoji } from './emojiAt';

it('finds emoji by their names first, and then by other words', () => {
	expect(findEmoji('smile')[0].emoji).toBe('😄');
	expect(findEmoji('+1')[0].emoji).toBe('👍');
	expect(findEmoji('TADA')[0].emoji).toBe('🎉');
	expect(findEmoji('party').map((e) => e.emoji)).toContain('🎉');
	expect(findEmoji('germany')[0].emoji).toBe('🇩🇪');
	expect(findEmoji('zzzz')).toEqual([]);
	expect(findEmoji('fa').length).toBeLessThanOrEqual(40);
});

it.each([
	[':sm', 'sm'],
	['Well done :tada', 'tada'],
	['(:+1', '+1'],
	['at 10:30', null],
	['https://x', null],
	['note:this', null],
	[':)', null],
	[':D', null],
	['done :tada now', null],
	['a: bc', null]
])('hears %j as asking for %j', (text, query) => {
	expect(askedEmoji(text)).toBe(query);
});
