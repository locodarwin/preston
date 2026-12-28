import { expect, it } from 'vitest';
import { Slice } from '@tiptap/pm/model';
import * as Y from 'yjs';
import { headless } from './headless';
import { drawnTables, isMarkdown, markdownIn } from './pastedMarkdown';
import { Pasting } from './pasting';

it('knows Markdown from words, code and settings', () => {
	for (const yes of [
		'- [ ] Milk',
		'Text\n\n  * [x] Done',
		'## Plan',
		'# Plan\n\nWords under it.',
		'Things:\n\n- one\n- two',
		'It is **so** here.',
		'See [this](https://example.org/a).',
		'Name | Count\n--- | ---\nA | 1',
		'```\n# a comment\n```',
		'1. One\n   - under it',
		'# Setup\n> Careful'
	])
		expect(isMarkdown(yes), yes).toBe(true);
	for (const no of [
		'Just words, and - a dash.',
		'One line\nand another',
		'5 * 3 * 2',
		'1984. A hard year.',
		'- one dash',
		'#!/bin/sh\n# say it\n\n## twice\necho hi',
		'# install\napt install jq\n# run\njq . a.json',
		'def f(**a, **b):\n    return 2**3**4',
		'steps:\n  - name: Build\n  - run: make\n  - uses: a/b',
		'## Totals\nint a = 1;\nint b = 2;\nreturn a + b;',
		'a | b\nc | d',
		'https://example.org/a_b_c'
	])
		expect(isMarkdown(no), no).toBe(false);
});

it('reads the tables a terminal draws', () => {
	const drawn = [
		'Here:',
		'  ┌───────┬───────┐',
		'  │ Name  │ Count │',
		'  ├───────┼───────┤',
		'  │ Green │ 1     │',
		'  │ pears │       │',
		'  ├───────┼───────┤',
		'  │ a|b   │ 2     │',
		'  └───────┴───────┘',
		'After.'
	].join('\n');
	expect(drawnTables(drawn)).toBe(
		'Here:\n| Name | Count |\n| --- | --- |\n| Green pears | 1 |\n| a\\|b | 2 |\n\nAfter.'
	);
	const plain = '┌───┬───┐\n│ a │ b │\n├───┼───┤\n│ 1 │ 2 │\n│ 3 │ 4 │\n└───┴───┘';
	expect(markdownIn(plain)).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |');
	// A tree of folders is none.
	const tree = 'src\n├── a.ts\n│   └── b.ts\n└── c.ts';
	expect(drawnTables(tree)).toBe(tree);
});

/** A note with this pasted in it, where the cursor is. */
function pasted(data: Record<string, string>, before = '', at?: number) {
	const h = headless(new Y.Doc(), [Pasting]);
	if (before) h.editor.commands.setContent(h.editor.markdown!.parse(before));
	h.editor.commands.setTextSelection(at ?? h.editor.state.doc.content.size - 1);
	const clipboardData = { getData: (type: string) => data[type] ?? '', files: [] };
	const taken = h.send('handlePaste', { clipboardData, preventDefault() {} }, Slice.empty);
	const markdown = h.editor.getMarkdown();
	h.close();
	return taken ? markdown.trim() : null;
}

it('puts Markdown that comes as words in the note as what it is', () => {
	const list = '- [ ] Milk\n- [x] Bread\n  - [ ] Rye';
	expect(pasted({ 'text/plain': list })).toBe(list);
	expect(pasted({ 'text/plain': '- [x] Bread' })).toBe('- [x] Bread');
	expect(pasted({ 'text/plain': '## Plan\r\n\r\n- a\r\n- b\r\n' })).toBe('## Plan\n\n- a\n- b');
	expect(pasted({ 'text/plain': 'so **very** much' }, 'It is ')).toBe('It is so **very** much');
	const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';
	expect(pasted({ 'text/plain': table })).toBe(table);
	expect(pasted({ 'text/plain': `${table}\n\nAfter` }, 'Before')).toBe(
		`Before\n\n${table}\n\nAfter`
	);
});

it('leaves to the editor what is no Markdown, or has more than words to it', () => {
	expect(pasted({ 'text/plain': 'Only words' })).toBeNull();
	expect(pasted({ 'text/plain': '## Plan', 'text/html': '<h2>Plan</h2>' })).toBeNull();
	expect(pasted({ 'text/plain': '- [ ] a' }, '```\nx\n```', 2)).toBeNull();
});
