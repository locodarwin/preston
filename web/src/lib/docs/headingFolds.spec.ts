import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { getSchema } from '@tiptap/core';
import type { DecorationSet } from '@tiptap/pm/view';
import { docExtensions } from './extensions';
import { foldHere, HeadingFolds, headingsIn } from './headingFolds';
import { headless, type Headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { markdownReader } from './ownMarkdown';

const extensions = docExtensions();
const schema = getSchema(extensions);
const markdown = markdownReader(extensions);
const open: Headless[] = [];
afterEach(() => open.splice(0).forEach((h) => h.close()));

const write = (doc: Y.Doc, md: string) => new MarkdownCopy(doc, schema).write(markdown.parse(md));
const NOTE = '# Top\n\nOne\n\n## Inner\n\nTwo\n\n## Inner\n\nThree\n\n# End\n\nFour';

function noteOf(md: string, remembered: string[] = []) {
	const doc = new Y.Doc();
	write(doc, md);
	const kept: string[][] = [];
	const h = headless(doc, [
		HeadingFolds.configure({ remembered, keep: (folded) => kept.push(folded) })
	]);
	open.push(h);
	/** The lines that are folded away. */
	const away = () => {
		const { state } = h.editor;
		const plugin = state.plugins.find((p) =>
			(p as unknown as { key: string }).key.startsWith('headingFolds')
		)!;
		return (plugin.props.decorations!.call(plugin, state) as DecorationSet)
			.find()
			.filter((d) => JSON.stringify(d).includes('folded-away') || attrs(d) === 'folded-away')
			.map((d) => state.doc.textBetween(d.from, d.to));
	};
	const attrs = (d: unknown) =>
		(d as { type: { attrs?: { class?: string } } }).type.attrs?.class ?? '';
	const at = (text: string) => {
		let found = 0;
		h.editor.state.doc.descendants((n, pos) => {
			if (!found && n.isText && n.text!.includes(text)) found = pos + n.text!.indexOf(text);
		});
		h.editor.commands.setTextSelection(found);
	};
	return { h, away, at, kept };
}

describe('the text under a heading', () => {
	it('goes down to the next heading of its size or a larger one', () => {
		const { h } = noteOf(NOTE);
		const said = headingsIn(h.editor.state.doc).map(({ from, to }) =>
			h.editor.state.doc.textBetween(from, to, ' ')
		);
		expect(said).toEqual(['One Inner Two Inner Three', 'Two', 'Three', 'Four']);
	});

	it('folds away and shows again, and the document never knows', () => {
		const { h, away, at, kept } = noteOf(NOTE);
		const before = Y.encodeStateAsUpdate(h.doc);
		at('Two');
		foldHere(h.editor);
		expect(away()).toEqual(['Two']);
		// The cursor was in it.
		expect(h.editor.state.selection.$head.parent.textContent).toBe('Inner');
		foldHere(h.editor);
		expect(away()).toEqual([]);
		expect(kept.map((k) => k.length)).toEqual([1, 0]);
		expect(kept.join()).not.toContain('Inner');
		expect(Y.encodeStateAsUpdate(h.doc)).toEqual(before);
	});

	it('is folded still when the note is opened again', () => {
		const first = noteOf(NOTE);
		first.at('Three');
		foldHere(first.h.editor);
		expect(noteOf(NOTE, first.kept[0]).away()).toEqual(['Three']);
	});

	it('stays folded while its heading is renamed, and while others write in the note', () => {
		const { h, away, at } = noteOf(NOTE);
		at('Four');
		foldHere(h.editor);
		at('End');
		h.type('The ');
		expect(away()).toEqual(['Four']);
		const there = new Y.Doc();
		Y.applyUpdate(there, Y.encodeStateAsUpdate(h.doc));
		write(there, `New\n\n${NOTE.replace('End', 'The End')}`);
		Y.applyUpdate(h.doc, Y.encodeStateAsUpdate(there));
		expect(h.text()).toContain('New\nTop');
		expect(away()).toEqual(['Four']);
	});

	it('shows when the cursor comes to be in it', () => {
		const { h, away, at } = noteOf(NOTE);
		at('Three');
		foldHere(h.editor);
		at('Two');
		expect(away()).toEqual(['Three']);
		at('Three');
		expect(away()).toEqual([]);
	});
});
