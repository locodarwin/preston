// Tabs in lists. The packages' readers make spaces of every tab in a list item, in its
// words and its code, though only the white space that sets a line in is theirs to count: a
// note's tabs were gone once it had been through the Markdown view. So another character
// stands in for each of the others while they take a list apart, and what an item holds is
// read with its tabs again. The server's reader keeps them by itself.
import { TaskList as BaseTaskList } from '@tiptap/extension-list';
import type { MarkdownLexerConfiguration, MarkdownToken } from '@tiptap/core';
import { Tokenizer, type Token, type TokenizerObject, type Tokens, type TokensList } from 'marked';

/** No character, so no text has it; one that does is read as the packages read it. */
const STAND_IN = '\uffff';
const kept = (s: string) => s.replaceAll(STAND_IN, '\t');

/** What a line begins with before its words: white space, markers and a bullet's box. */
const LEAD = /^[ \t]*(?:(?:[-+*](?:[ \t]+\[[ xX]\])?|\d{1,9}[.)])[ \t]+)*/;
const FENCE = /^([ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*)(`{3,}(?=[^`]*$)|~{3,})/;
/** Where a list surely ends: at a line below a blank one that is not set in and begins no item. */
const END = /\n[ \t]*\n(?=[^\s\-+*\d])/;

/** How far in a line's text is after these characters. */
const columns = (s: string) => [...s].reduce((at, c) => at + (c === '\t' ? 4 - (at % 4) : 1), 0);

/** The list at the start of the text, with its tabs stood in for, or null if it has none. */
function stoodIn(src: string): string | null {
	const end = END.exec(src)?.index ?? src.length;
	const list = src.slice(0, end);
	if (!list.includes('\t') || list.includes(STAND_IN)) return null;
	let fence: { mark: string; at: number } | null = null;
	return list
		.split('\n')
		.map((line) => {
			const space = /^[ \t]*/.exec(line)![0];
			// Code ends with its item, closed or not.
			if (fence && line.trim() && columns(space) < fence.at - 3) fence = null;
			if (fence) {
				const closes = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
				let from = 0;
				while (from < space.length && columns(space.slice(0, from)) < fence.at) from++;
				if (closes?.startsWith(fence.mark)) fence = null;
				return line.slice(0, from) + line.slice(from).replaceAll('\t', STAND_IN);
			}
			const open = FENCE.exec(line);
			if (open) fence = { mark: open[2], at: columns(open[1]) };
			const words = LEAD.exec(line)![0].length;
			const last = Math.max(words, line.trimEnd().length);
			return (
				line.slice(0, words) + line.slice(words, last).replaceAll('\t', STAND_IN) + line.slice(last)
			);
		})
		.join('\n');
}

/** Markdown's own lists. */
export const listWithTabs: TokenizerObject['list'] = function (this: Tokenizer, src) {
	const read = (s: string) => Tokenizer.prototype.list.call(this, s);
	// Most text is no list, and this is asked of all of it.
	const list = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|\n|$)/.test(src) ? stoodIn(src) : null;
	if (list === null) return read(src);
	const { lexer } = this;
	const { blockTokens } = lexer;
	lexer.blockTokens = (s: string, tokens?: Token[], last?: boolean) =>
		blockTokens.call(lexer, kept(s), tokens as TokensList, last);
	try {
		const token = read(list);
		if (!token) return token;
		const items = token.items.map((i): Tokens.ListItem => ({
			...i,
			raw: kept(i.raw),
			text: kept(i.text)
		}));
		return { ...token, raw: kept(token.raw), items };
	} finally {
		lexer.blockTokens = blockTokens;
	}
};

/** Checklists, which have a reader of their own. */
export const TaskList = BaseTaskList.extend({
	markdownTokenizer: {
		...BaseTaskList.config.markdownTokenizer!,
		tokenize(src: string, tokens: MarkdownToken[], lexer: MarkdownLexerConfiguration) {
			const { tokenize } = BaseTaskList.config.markdownTokenizer!;
			const list = /^\s*[-+*]\s+\[[ xX]\]\s/.test(src) ? stoodIn(src) : null;
			if (list === null) return tokenize(src, tokens, lexer);
			const token = tokenize(list, tokens, {
				...lexer,
				inlineTokens: (s: string) => lexer.inlineTokens(kept(s)),
				blockTokens: (s: string) => lexer.blockTokens(kept(s)),
				...(lexer.isParagraphContinuation && {
					isParagraphContinuation: (s: string) => lexer.isParagraphContinuation!(kept(s))
				})
			});
			return token && { ...token, raw: kept(token.raw ?? '') };
		}
	}
});
