// Markdown the server keeps for a note, as the editor's JSON. Loaded only
// for text that has no live document on this device.
import type { JSONContent } from '@tiptap/core';
import { docExtensions } from './extensions';
import { markdownReader, type MarkdownManager } from './ownMarkdown';

let reader: MarkdownManager | undefined;

export function readMarkdown(body: string): JSONContent {
	reader ??= markdownReader(docExtensions());
	return reader.parse(body);
}
