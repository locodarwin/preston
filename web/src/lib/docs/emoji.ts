// The emoji that `:` and a word offer in a text. Loaded the first time that is typed.
import { EMOJI } from './emojiList';

export interface Emoji {
	emoji: string;
	/** What it goes by, the first of its names as people read it. */
	name: string;
	names: string[];
	words: string[];
}

const all: Emoji[] = EMOJI.trim()
	.split('\n')
	.map((line) => {
		const [emoji, names, words] = line.split('|');
		const each = names.split(' ');
		return {
			emoji,
			name: each[0].replaceAll('_', ' '),
			names: each,
			words: [...each.flatMap((n) => n.split('_')), ...words.split(' ')].filter(Boolean)
		};
	});

/** The emoji for what was typed: that name itself, then names that begin so, then other words. */
export function findEmoji(typed: string, most = 40): Emoji[] {
	const q = typed.toLowerCase();
	const rank = (e: Emoji) =>
		e.names.includes(q)
			? 0
			: e.names.some((n) => n.startsWith(q))
				? 1
				: e.words.includes(q)
					? 2
					: e.words.some((w) => w.startsWith(q))
						? 3
						: 4;
	return all
		.map((e) => ({ e, r: rank(e) }))
		.filter(({ r }) => r < 4)
		.sort((a, b) => a.r - b.r)
		.slice(0, most)
		.map(({ e }) => e);
}
