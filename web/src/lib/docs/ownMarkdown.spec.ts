import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import { docExtensions } from './extensions';
import { headless } from './headless';
import { readMarkdown } from './markdownBody';
import { editorMarkdown, markdownReader } from './ownMarkdown';
import { typedText } from '../recovered/read';
import * as Y from 'yjs';

describe('Markdown of its own for each editor', () => {
	it('leaves nothing in the parser that all share', () => {
		headless(new Y.Doc()).close();
		readMarkdown('A ==bright== day');
		typedText([], []);
		markdownReader(docExtensions()).parse('- one');
		expect(marked.defaults.extensions ?? null).toBeNull();
	});

	it('gives no two editors the same one', () => {
		const [one, two] = [editorMarkdown(), editorMarkdown()];
		expect(one.options.marked).not.toBe(two.options.marked);
		expect([one.options.marked, two.options.marked]).not.toContain(marked);
	});
});
