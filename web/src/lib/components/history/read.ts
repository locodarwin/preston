// A version keeps a note's text as Markdown. Here it is read as the editor's own
// blocks, so that it can be set beside the text as it is now and put back into
// it.
import { getSchema, type JSONContent } from '@tiptap/core';
import type { Node as PNode, Schema } from '@tiptap/pm/model';
import { ApiError } from '../../api/client';
import { docExtensions } from '../../docs/extensions';
import { readMarkdown } from '../../docs/markdownBody';

let own: Schema | undefined;
/** What a note's text may hold, for reading a version with no editor open. */
export const noteSchema = (): Schema => (own ??= getSchema(docExtensions()));

/** The words of something the editor has no block for, each line as a paragraph. */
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

/** A text's blocks. What the editor cannot hold comes as its words. */
export function blocksOfText(markdown: string, schema: Schema = noteSchema()): PNode[] {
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
		/\]\((?:<[^>\n]*>|(?:\\.|\([^()\n]*\)|[^()\s\\])*)(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?\s*\)/g,
		']'
	],
	[
		/^((?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?:[ \t]+\[[ xX]\])?(?=[ \t])))*[ \t]*>[ \t]*)\[![a-z]+\]/gim,
		'$1'
	],
	[/^([ \t]*(?:>[ \t]*)*(?:[-*+][ \t]+|\d+[.)][ \t]+)*)(?:```|~~~)[^\n]*$/gm, '$1'],
	[/^[ \t>]*(?:(?:[-*+]|\d+[.)])(?:[ \t]+|$)(?:\[[ xX]\][ \t])?(?:>[ \t]*)*)+/gm, ''],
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

/** A text's blocks to put in a note. It throws where they would lack any of its words. */
export function blocksToPut(markdown: string, schema: Schema = noteSchema()): PNode[] {
	const blocks = blocksOfText(markdown, schema);
	if (readsWhole(markdown, blocks)) return blocks;
	throw new ApiError('unreadable', LOSES_WORDS, 0);
}
