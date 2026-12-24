/** The most characters an icon has, as the server holds it to. */
const MOST = 40;

/** The first emoji in what someone typed or pasted, or empty when there is none. */
export function emojiIn(text: string): string {
	const parts = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text);
	for (const { segment } of parts)
		if (
			/\p{Emoji_Presentation}|\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(
				segment
			)
		)
			return segment.length <= MOST ? segment : '';
	return '';
}

/** Some to choose from at once. Any other can be typed. */
export const EMOJI = [
	...['📝', '📌', '⭐', '❤️', '🔥', '💡', '✅', '⚠️', '❓', '🎯', '🏠', '🔧'],
	...['🚗', '✈️', '🏕️', '🌱', '🌳', '🌸', '☀️', '🌧️', '🐶', '🐱', '🍎', '🍲'],
	...['☕', '🎂', '🎁', '🛒', '💰', '💼', '🎓', '📅', '📖', '🎵', '📷', '💻']
];
