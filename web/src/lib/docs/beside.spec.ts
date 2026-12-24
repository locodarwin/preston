// The same note in two editors side by side, over one document: what is typed in one is in
// the other, and each takes back its own.
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { headless, type Headless } from './headless';

function sideBySide() {
	const doc = new Y.Doc();
	const left = headless(doc);
	left.editor.commands.setContent({
		type: 'doc',
		content: ['She rows out.', 'The boat is empty.'].map((text) => ({
			type: 'paragraph',
			content: [{ type: 'text', text }]
		}))
	});
	left.undo.clear();
	return { doc, left, right: headless(doc) };
}
function after(h: Headless, words: string): number {
	let at = -1;
	h.editor.state.doc.descendants((n, pos) => {
		const i = n.isText ? n.text!.indexOf(words) : -1;
		if (i >= 0 && at < 0) at = pos + i + words.length;
	});
	if (at < 0) throw new Error(`no "${words}" in ${h.text()}`);
	return at;
}
function type(h: Headless, behind: string, words: string) {
	h.editor.commands.setTextSelection(after(h, behind));
	h.type(words);
}

describe('two editors of one note', () => {
	it('have the same text, in the same line too', () => {
		const { left, right } = sideBySide();
		type(left, 'She rows', ' slowly');
		type(right, 'She', ' never');
		right.press('Enter');
		type(left, 'The boat', ' there');
		expect(left.text()).toBe('She never\n rows slowly out.\nThe boat there is empty.');
		expect(right.text()).toBe(left.text());
	});

	it('take back what was done in each, and not what was done in the other', () => {
		const { left, right } = sideBySide();
		type(left, 'She rows', ' slowly');
		type(right, 'boat is', ' not');
		left.undo.undo();
		expect(left.text()).toBe('She rows out.\nThe boat is not empty.');
		expect(right.text()).toBe(left.text());
		expect(left.undo.undo()).toBeNull();
		right.undo.undo();
		expect(left.text()).toBe('She rows out.\nThe boat is empty.');
		left.undo.redo();
		expect(right.text()).toBe('She rows slowly out.\nThe boat is empty.');
	});

	it.each([1, 2, 3, 4, 5, 6])('end with the same note whatever is done in them, %i', (seed) => {
		const { doc, left, right } = sideBySide();
		let n = seed * 7919;
		const pick = (below: number) => (n = (n * 48271) % 2147483647) % below;
		for (let i = 0; i < 150; i++) {
			const h = pick(2) ? left : right;
			const { size } = h.editor.state.doc.content;
			h.editor.commands.setTextSelection(1 + pick(size - 1));
			const what = pick(8);
			if (what < 4) h.type('abcdefgh'[pick(8)] + pick(10));
			else if (what === 4) h.press('Enter');
			else if (what === 5) h.press('Backspace');
			else if (what === 6) h.undo.undo();
			else h.undo.redo();
			expect(left.editor.getJSON()).toEqual(right.editor.getJSON());
		}
		// And a third, opened now, has it from the document.
		expect(headless(doc).text()).toBe(left.text());
	});
});
