// The items of lists, as Markdown has them. The editor's items begin with a paragraph and
// hold nothing but blocks, and one that is anything else is deleted when it is shown, words
// and all. Markdown's own reader gives a first line over a divider as a heading, and the
// lines below a checklist or a divider as loose words. The server reads the same
// (readItem in server/internal/ydoc/markdown.go).
import type { JSONContent, MarkdownToken } from '@tiptap/core';
import { HorizontalRule as BaseHorizontalRule } from '@tiptap/extension-horizontal-rule';
import { ListItem as BaseListItem } from '@tiptap/extension-list';

/** Loose words among a box's or an item's blocks, as paragraphs. */
export const asBlocks = (tokens: MarkdownToken[]): MarkdownToken[] =>
	tokens.map((t) => (t.type === 'text' ? { ...t, type: 'paragraph' } : t));

/** An item's blocks with its first line as a paragraph, and a divider under it as one. */
export function withoutHeading(tokens: MarkdownToken[]): MarkdownToken[] {
	const [first, ...rest] = tokens;
	if (first?.type !== 'heading') return tokens;
	const line = { type: 'paragraph', raw: first.text, text: first.text, tokens: first.tokens };
	const ruled = first.depth === 2 && !/^\s*#/.test(first.raw ?? '');
	return [line, ...(ruled ? [{ type: 'hr', raw: '---' }] : []), ...rest];
}

export const ListItem = BaseListItem.extend({
	parseMarkdown(token, helpers) {
		const tokens = asBlocks(withoutHeading(token.tokens ?? []));
		return this.parent!({ ...token, tokens }, helpers);
	},
	renderMarkdown(node, helpers, context) {
		const md = this.parent!(node, helpers, context);
		const [first, next] = node.content ?? [];
		if (first?.type !== 'paragraph' || first.content?.length) return md;
		if (!next || next.type?.endsWith('List')) return md;
		// A marker with nothing after it is read as words, or ends its item.
		return md.replace(/^(\S+ )(?!&nbsp;)/, '$1&nbsp;');
	}
});

const says = (n?: JSONContent | null) =>
	n?.type === 'paragraph' && !!n.content?.some((c) => c.type !== 'hardBreak');

/** A divider, apart from the words over it in a list, which would be a heading. */
export const HorizontalRule = BaseHorizontalRule.extend({
	renderMarkdown(_node, _helpers, { parentType, previousNode }) {
		// A checklist's empty line has nothing in it to be one.
		const apart = parentType === 'listItem' || (parentType === 'taskItem' && says(previousNode));
		return apart ? '\n---' : '---';
	}
});
