// A version or a draft keeps a scene's text as Markdown. Here it is read as
// the editor's own blocks, so that it can be set beside the text as it is now
// and put back into it.
import { getSchema, type JSONContent } from '@tiptap/core';
import type { Node as PNode, Schema } from '@tiptap/pm/model';
import { ApiError } from '../../api/client';
import { bookExtensions } from '../../manuscript/schema';
import { readMarkdown } from '../exchange/markdownBody';
import { compare } from './compare';

let own: Schema | undefined;
/** What a book's text may hold, for reading a draft with no editor open. */
export const bookSchema = (): Schema => (own ??= getSchema(bookExtensions()));

/** The words of something the manuscript has no block for, each line as a paragraph. */
function asWords(json: JSONContent, schema: Schema): PNode[] {
	const lines: string[] = [];
	const read = (n: JSONContent): string => {
		if (n.text) return n.text;
		const all = (n.content ?? []).map(read);
		if (n.content?.some((c) => c.type === 'text')) {
			lines.push(all.join(''));
			return '';
		}
		return '';
	};
	const left = read(json);
	if (left) lines.push(left);
	return lines.map((l) => schema.nodes.paragraph.create(null, l ? schema.text(l) : null));
}

/** A text's blocks. What the manuscript cannot hold comes as its words. */
export function blocksOfText(markdown: string, schema: Schema = bookSchema()): PNode[] {
	if (!markdown.trim()) return [];
	return (readMarkdown(markdown).content ?? []).flatMap((json) => {
		try {
			const node = schema.nodeFromJSON(json);
			node.check();
			return node.isBlock ? [node] : [schema.nodes.paragraph.create(null, node)];
		} catch {
			return asWords(json, schema);
		}
	});
}

/** The letters and digits of a text, which every word is made of. */
const letters = (text: string) => text.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '');

// What Markdown writes with letters or digits that are no words of the text,
// or that read as other letters: an address, the kind of a box, a list's
// number, a box to tick, the language of code, a tag, a character by its name.
const MARKS: [RegExp, string][] = [
	[
		/\]\((?:<[^>\n]*>|(?:\\.|\([^()\n]*\)|[^()\s\\])*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g,
		']'
	],
	[/^([ \t]*(?:>[ \t]*)+)\[![a-z]+\]/gim, '$1'],
	[/^([ \t]*(?:>[ \t]*)*(?:[-*+][ \t]+|\d+[.)][ \t]+)*)(?:```|~~~)[^\n]*$/gm, '$1'],
	[/^[ \t>]*(?:(?:[-*+]|\d+[.)])(?:[ \t]+|$)(?:\[[ xX]\][ \t])?)+/gm, ''],
	[/<[^<>]*>/g, ''],
	[/[\p{L}\p{N}]*&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);[\p{L}\p{N}]*/giu, '']
];

/**
 * Whether every word of a Markdown text is among the blocks that were read
 * from it, in its order. More may be there, but none may be missing: what
 * reads short is not to be put in the place of anything.
 */
export function readsWhole(markdown: string, blocks: readonly PNode[]): boolean {
	let left = markdown;
	for (const [mark, to] of MARKS) left = left.replace(mark, to);
	const words = letters(left);
	let read = '';
	const add = (value: unknown) => {
		if (typeof value === 'string') read += value;
	};
	for (const block of blocks)
		for (const n of [block, ...nodesIn(block)]) {
			if (n.isText) add(n.text);
			else if (n.isLeaf) Object.values(n.attrs).forEach(add);
		}
	read = letters(read);
	let at = 0;
	for (const c of words) {
		at = read.indexOf(c, at) + 1;
		if (!at) return false;
	}
	return true;
}

function nodesIn(block: PNode): PNode[] {
	const all: PNode[] = [];
	block.descendants((n) => void all.push(n));
	return all;
}

export const LOSES_WORDS =
	'Nothing was changed, because some words of this text would be lost. Copy what you need from it instead.';

/** A text's blocks to put in a scene. It throws where they would lack any of its words. */
export function blocksToPut(markdown: string, schema: Schema = bookSchema()): PNode[] {
	const blocks = blocksOfText(markdown, schema);
	if (readsWhole(markdown, blocks)) return blocks;
	throw new ApiError('unreadable', LOSES_WORDS, 0);
}

/** How many words went and came between two texts, as their comparison on the screen counts them. */
export function wordsBetween(before: string, after: string): { added: number; removed: number } {
	if (before === after) return { added: 0, removed: 0 };
	const { added, removed } = compare(blocksOfText(before), blocksOfText(after));
	return { added, removed };
}
