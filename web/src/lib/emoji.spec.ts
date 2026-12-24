import { expect, it } from 'vitest';
import { EMOJI, emojiIn } from './emoji';

it('takes the first emoji of what was typed, whole', () => {
	expect(emojiIn('🏠')).toBe('🏠');
	expect(emojiIn(' home 👩‍🌾🏠')).toBe('👩‍🌾');
	expect(emojiIn('🇳🇱🇫🇷')).toBe('🇳🇱');
	expect(emojiIn('1️⃣')).toBe('1️⃣');
	for (const none of ['', 'home', '12', '<b>', 'é']) expect(emojiIn(none)).toBe('');
	for (const e of EMOJI) expect(emojiIn(e)).toBe(e);
});
