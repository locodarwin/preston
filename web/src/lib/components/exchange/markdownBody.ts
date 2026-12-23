// Markdown the server keeps for a section, as the editor's JSON. Loaded only
// for text that has no live document on this device.
import type { JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import { docExtensions } from '../../docs/extensions';

let reader: MarkdownManager | undefined;

export function readMarkdown(body: string): JSONContent {
	reader ??= new MarkdownManager({ extensions: docExtensions() });
	return reader.parse(body);
}
