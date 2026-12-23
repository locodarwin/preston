// Counting words in a section's Markdown, for the numbers beside sections and
// projects.

import { treeOf, type SectionNode, type TreeSection } from './tree';
import type { Section } from '../sync/entities';

// Counts by text: a list draws each section's again and again while someone
// types in one. Dropped whole when it grows large.
const counted = new Map<string, number>();
const KEEP = 5000;

/** Markdown's own text: what is written, not the marks, addresses and tags around it. */
export function plainText(markdown: string): string {
	return (
		markdown
			// Images show no words; a link shows its own and not its address.
			.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
			.replace(/\]\([^)]*\)/g, '] ')
			.replace(/<!--[\s\S]*?-->/g, ' ')
			.replace(/<\/?[a-z][^<>]*>/gi, '')
			// An empty line is kept as a no-break space.
			.replace(/&nbsp;/g, ' ')
			// Marks inside or around a word don't split it: **un**done is one word.
			.replace(/\\?[*_~`[\]#>|\\]/g, '')
	);
}

/** The end of a text, for where writing stopped: "…and shut the door." */
export function lastWords(markdown: string, count: number): string {
	// Only the end is read: a chapter may be long, and this shows a line of it.
	const words = plainText(markdown.slice(-count * 60))
		.split(/\s+/)
		.filter(Boolean);
	if (!words.length) return '';
	const all = words.length <= count && markdown.length <= count * 60;
	return (all ? '' : '…') + words.slice(-count).join(' ');
}

/** The words in Markdown: what is written, not the marks, addresses and tags around it. */
export function countWords(markdown: string): number {
	if (!markdown) return 0;
	const known = counted.get(markdown);
	if (known !== undefined) return known;
	const text = plainText(markdown);
	// A word has a letter or digit in it; a dash alone between spaces is none,
	// and an em or en dash joins two words.
	const n = text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’.,:@/&+-]*/gu)?.length ?? 0;
	if (counted.size >= KEEP) counted.clear();
	counted.set(markdown, n);
	return n;
}

type Counted = TreeSection & Pick<Section, 'included' | 'body'>;

/**
 * The words of each section with what is in it, and of the book. What is left
 * out of the book, and front and back matter, have counts of their own that go
 * no further up, as in the manuscript (Counts in manuscript/outline.ts).
 * `own` says a section's own words when its text here is behind.
 */
export function wordTotals<S extends Counted>(
	sections: S[],
	own: (s: S) => number = (s) => countWords(s.body)
): { book: number; of: Map<string, number> } {
	const of = new Map<string, number>();
	const add = (nodes: SectionNode<S>[]): number => {
		let sum = 0;
		for (const { section: s, children } of nodes) {
			const words = own(s) + add(children);
			of.set(s.id, words);
			if (s.included && s.kind !== 'matter') sum += words;
		}
		return sum;
	};
	return { book: add(treeOf(sections)), of };
}

/** The words of a book. */
export const wordsOf = (sections: Counted[]): number => wordTotals(sections).book;

// One for them all: toLocaleString makes a new one at each call, which is most of
// the work of drawing the contents of a long book.
const grouped = new Intl.NumberFormat('en-US');

/** "12,480". */
export const numberLabel = (n: number): string => grouped.format(n);

/** "1 word", "12,480 words". */
export const wordsLabel = (n: number): string => `${numberLabel(n)} ${n === 1 ? 'word' : 'words'}`;
