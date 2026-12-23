// Words and characters in the book as it is typed. A paragraph is counted
// once and remembered with its node, which never changes, so a key press
// counts one paragraph again and nothing else. A word is what book/words.ts
// says it is in Markdown: a letter or digit and what is joined to it, with a
// dash between two words parting them.
import type { Node as PNode } from '@tiptap/pm/model';

export interface Count {
	words: number;
	/** Characters, spaces included; a line's end is none. */
	chars: number;
}

export const NONE: Count = { words: 0, chars: 0 };

// What each of the first characters is: 1 starts or goes on a word, 2 only
// goes on one, 0 ends one. The rest are looked up as they come.
const kinds = new Uint8Array(0x10000).fill(255);
const LETTER = /[\p{L}\p{N}]/u;
const JOINS = /[\p{M}'’.,:@/&+-]/u;
function kindOf(code: number, char: string): number {
	const known = code < 0x10000 ? kinds[code] : 255;
	if (known !== 255) return known;
	const kind = LETTER.test(char) ? 1 : JOINS.test(char) ? 2 : 0;
	if (code < 0x10000) kinds[code] = kind;
	return kind;
}

export function countWords(text: string): number {
	let n = 0;
	let inWord = false;
	for (let i = 0; i < text.length; i++) {
		let code = text.charCodeAt(i);
		let char = '';
		if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length) {
			code = text.codePointAt(i)!;
			char = text.slice(i, i + 2);
			i++;
		} else if (kinds[code] === 255) char = text[i];
		const kind = kindOf(code, char);
		if (kind === 1 && !inWord) {
			inWord = true;
			n++;
		} else if (kind === 0) inWord = false;
	}
	return n;
}

const counted = new WeakMap<PNode, Count>();

/** The words and characters in a node: a paragraph, or a whole section. */
export function count(node: PNode): Count {
	const known = counted.get(node);
	if (known) return known;
	let words = 0;
	let chars = 0;
	if (node.isTextblock) {
		// An image or a line break parts two words.
		const text = node.textBetween(0, node.content.size, undefined, '\n');
		words = countWords(text);
		chars = text.length;
	} else
		node.forEach((child) => {
			const c = count(child);
			words += c.words;
			chars += c.chars;
		});
	const total = { words, chars };
	counted.set(node, total);
	return total;
}
