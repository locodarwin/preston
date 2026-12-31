// The colors of code, within limits. highlight.js reads some text at a cost that grows with
// the square of its length, and code in no language is read in each one it knows: twenty
// thousand characters of plain words took three seconds, again at every key pressed.
import type { createLowlight } from 'lowlight';

type Lowlight = ReturnType<typeof createLowlight>;
type Colors = ReturnType<Lowlight['highlight']>;

/** The longest code that is given colors, in characters: in a language it names, and in none. */
const LONGEST = 20_000;
const LONGEST_UNNAMED = 4_000;
/** How long the blocks of a note may take together before the rest stay plain for now, in milliseconds. */
const TOGETHER = 200;
/** How many blocks' colors are kept, so that only the one being written in is read again. */
const KEPT = 200;

const plain = (text: string): Colors => ({
	type: 'root',
	children: [{ type: 'text', value: text }],
	data: { language: undefined, relevance: 0 }
});

export function withinLimits(lowlight: Lowlight, now = () => performance.now()): Lowlight {
	const kept = new Map<string, Colors>();
	let spent = 0;
	let last = -Infinity;
	function colors(key: string, text: string, longest: number, read: () => Colors): Colors {
		if (text.length > longest) return plain(text);
		const had = kept.get(key);
		if (had) {
			kept.delete(key);
			kept.set(key, had);
			return had;
		}
		const began = now();
		// One pass over a note comes right after another block's; the next has its time anew.
		if (began - last > 20) spent = 0;
		if (spent > TOGETHER) {
			last = began;
			return plain(text);
		}
		const made = read();
		last = now();
		spent += last - began;
		kept.set(key, made);
		if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
		return made;
	}
	return {
		...lowlight,
		highlight: (language, text, options) =>
			colors(`${language}\n${text}`, text, LONGEST, () =>
				lowlight.highlight(language, text, options)
			),
		highlightAuto: (text, options) =>
			colors(`\n${text}`, text, LONGEST_UNNAMED, () => lowlight.highlightAuto(text, options))
	};
}
