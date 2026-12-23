// The paragraphs of a document as spelling sees them, and what is known to be
// wrong in each. Editors keep a paragraph's node as it is until something in
// it changes, so what was found is kept by node and is never out of place.

import type { Mark, Node } from '@tiptap/pm/model';
import type { Spelling } from './service.js';
import { findWords, plainWord, type Word } from './words.js';

export interface Range {
	from: number;
	to: number;
}

/** A misspelling, placed from the start of what holds it. */
export interface Mistake extends Range {
	// How the dictionary is asked about it (words.ts).
	key: string;
}

export interface Block {
	node: Node;
	// Where its text begins in the document.
	start: number;
}

export interface Skips {
	// Paragraphs to leave alone, such as a script's scene headings.
	node?: (node: Node) => boolean;
	// Marked text to leave alone, such as words suggested for removal.
	mark?: (mark: Mark) => boolean;
}

const OBJECT = '\uFFFC';

/** A paragraph's text, with a stand-in for each place that holds none. */
export function textOf(block: Node, skips: Skips = {}): string {
	let text = '';
	block.forEach((node) => {
		if (node.isText) {
			const skip = node.marks.some((mark) => mark.type.spec.code || skips.mark?.(mark));
			text += skip ? OBJECT.repeat(node.nodeSize) : node.text;
		} else
			text += node.type.name.toLowerCase().includes('break') ? '\n' : OBJECT.repeat(node.nodeSize);
	});
	return text;
}

/** The paragraphs a range of a document touches, until one is refused. */
export function eachBlock(
	doc: Node,
	{ from, to }: Range,
	skips: Skips,
	then: (block: Block) => boolean | void
) {
	let stopped = false;
	doc.nodesBetween(Math.max(0, from), Math.min(to, doc.content.size), (node, pos) => {
		if (stopped) return false;
		if (!node.isTextblock) return !skips.node?.(node);
		if (node.type.spec.code || node.content.size === 0 || skips.node?.(node)) return false;
		stopped = then({ node, start: pos + 1 }) === false;
		return false;
	});
}

export class Findings {
	#service: Spelling;
	#skips: Skips;
	#known = new WeakMap<Node, { version: number; mistakes: readonly Mistake[] }>();

	constructor(service: Spelling, skips: Skips) {
		this.#service = service;
		this.#skips = skips;
	}

	/** What is wrong in a paragraph, or undefined while nobody has looked. */
	of(node: Node): readonly Mistake[] | undefined {
		const known = this.#known.get(node);
		return known?.version === this.#service.version ? known.mistakes : undefined;
	}

	/** The words of a paragraph, to be handed back to find(). */
	read(node: Node): { node: Node; words: Word[]; text: string } {
		const text = textOf(node, this.#skips);
		return { node, words: findWords(text), text };
	}

	/** Checks paragraphs that were read. False when they are still unknown. */
	async find(read: { node: Node; words: Word[]; text: string }[]): Promise<boolean> {
		const keys = new Set<string>();
		for (const { words } of read) for (const { key } of words) keys.add(key);
		const { version } = this.#service;
		if (!(await this.#service.check(keys))) return false;
		if (version !== this.#service.version) return false;
		for (const { node, words, text } of read) {
			const mistakes = words.flatMap((word) => this.#mistakes(word, text));
			this.#known.set(node, { version, mistakes });
		}
		return true;
	}

	#mistakes(word: Word, text: string): Mistake[] {
		const wrong = this.#service.known(word.key) ?? 0;
		if (wrong === 0) return [];
		if (word.parts.length === 1) return [{ from: word.from, to: word.to, key: word.key }];
		// Only the pieces of "well-knwon" that are wrong are marked.
		return word.parts
			.filter((_, i) => wrong & (1 << Math.min(i, 30)))
			.map(([from, to]) => ({ from, to, key: plainWord(text.slice(from, to)) }));
	}
}
