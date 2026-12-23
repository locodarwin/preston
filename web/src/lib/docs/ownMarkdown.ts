// Markdown for an editor, or for reading text without one. The package keeps a parser
// that everything shares unless it is given one, and puts what each editor adds to it on top
// of what is there: it then holds on to every editor there was, and asks each of them about
// every line it reads. So each gets a parser of its own here, and it goes with it.
import type { AnyExtension } from '@tiptap/core';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import { Marked, type marked } from 'marked';

export type { MarkdownManager };

const own = () => new Marked() as unknown as typeof marked;

/** The Markdown extension for one editor. Another editor needs another one. */
export const editorMarkdown = (parser = own()) => Markdown.configure({ marked: parser });

/** Reads and writes Markdown with no editor. Making one takes longer than reading a note with it. */
export const markdownReader = (extensions: AnyExtension[], parser = own()) =>
	new MarkdownManager({ marked: parser, extensions });
