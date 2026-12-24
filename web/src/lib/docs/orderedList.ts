// Numbered lists, which Markdown marks by a number alone. The package's own
// reader also took one or two letters, or a Roman numeral, with "." or ")" for
// a marker: a paragraph beginning "No.", "Mr." or "I." became a list, and the
// word was gone. Markdown has no such lists and the server reads none
// (server/internal/ydoc), so that reader is left out and Markdown's own is
// used, here and for text that is pasted. Pasted or imported HTML that says it
// is a lettered list is still one.
//
// Typed or pasted as plain words, a number starts a list only where it can be a
// count: "1984. It was a hard year." keeps its year. Written as Markdown, in a
// file or the Markdown view, it is a list that starts at 1984, as Markdown has it.
import { InputRule, type JSONContent, type MarkdownToken } from '@tiptap/core';
import { OrderedList as BaseOrderedList } from '@tiptap/extension-list';
import { Plugin } from '@tiptap/pm/state';
import { withoutHeading } from './listItem';

/** A box, which only bullets have, as the words typed. */
const asWords = (t: MarkdownToken): MarkdownToken =>
	t.type === 'checkbox' ? { type: 'text', raw: t.raw, text: t.raw } : t;

/** An item with its text as paragraphs, and one to begin with. A box is beside the text, or in it where items are apart. */
function plainItem(item: MarkdownToken): MarkdownToken {
	const tokens: MarkdownToken[] = [];
	let box: MarkdownToken[] = [];
	const paragraph = (rest: MarkdownToken[] = []) => {
		tokens.push({ type: 'paragraph', tokens: [...box, ...rest.map(asWords)] });
		box = [];
	};
	for (const t of withoutHeading(item.tokens ?? [])) {
		if (t.type === 'checkbox') box = [asWords(t)];
		else if (t.type === 'text' || t.type === 'paragraph') paragraph(t.tokens);
		else {
			if (box.length || !tokens.length) paragraph();
			tokens.push(t);
		}
	}
	if (box.length || !tokens.length) paragraph();
	return { ...item, tokens };
}

/** A first item with nothing in it but the spaces after its marker, as the editor writes one. */
const EMPTY_FIRST = /^( {0,3}\d{1,9}[.)])[ \t]+(?=\n|$)/;

/** What starts a list as it is typed, and what the first of several pasted lines starts with. */
const TYPED = /^(\d{1,3})\.\s$/;
const PASTED = /^\s*\d{1,3}[.)]\s/;

export const OrderedList = BaseOrderedList.extend({
	markdownTokenizer: {
		name: 'orderedList',
		level: 'block',
		start: () => -1,
		// Every list but this one is left to Markdown's own reader, which takes an
		// empty first item only without spaces after it.
		tokenize(src, _tokens, lexer) {
			const m = EMPTY_FIRST.exec(src);
			if (!m) return undefined;
			// The list goes no further than a line that neither is set in nor begins an item,
			// below a blank one, and only that much is read again.
			const end = src.search(/\n[ \t]*\n(?=[^\s\d])/);
			const lines = end < 0 ? src : src.slice(0, end);
			const [list] = lexer.blockTokens(m[1] + lines.slice(m[0].length));
			if (list?.type !== 'list') return undefined;
			return { ...list, raw: m[0] + (list.raw ?? '').slice(m[1].length) };
		}
	},
	parseMarkdown(token, helpers) {
		const list = this.parent!({ ...token, items: token.items?.map(plainItem) }, helpers);
		// The package takes a list that begins with 0 for one that begins with 1.
		return token.ordered && token.start === 0
			? { ...(list as JSONContent), attrs: { ...(list as JSONContent).attrs, start: 0 } }
			: list;
	},
	addInputRules() {
		return (this.parent?.() ?? []).map(
			({ handler, undoable }) => new InputRule({ find: TYPED, handler, undoable })
		);
	},
	// The package's paste makes a list of plain lines that are all numbered in
	// turn, "I." and "a)" among them. Lines are a list here by digits alone.
	addProseMirrorPlugins() {
		return (this.parent?.() ?? []).map((theirs) => {
			const { handlePaste } = theirs.props;
			return new Plugin({
				...theirs.spec,
				props: {
					...theirs.spec.props,
					handlePaste(view, event, slice) {
						const text = event.clipboardData?.getData('text/plain') ?? '';
						const lines = text.split('\n').filter((l) => l.trim());
						if (!lines.length || !PASTED.test(lines[0])) return false;
						if (lines.some((l) => !/^\s*\d/.test(l))) return false;
						return handlePaste?.call(theirs, view, event, slice);
					}
				}
			});
		});
	}
});
