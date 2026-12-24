import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { snippet } from '../find/inText';
import { FRAGMENT } from '../sync/liveBody';
import { docExtensions } from './extensions';
import { findIn, FoundMarks, markFound, replaceIn } from './found';
import { headless, type Headless } from './headless';
import { MarkdownCopy } from './markdownCopy';
import { markdownReader } from './ownMarkdown';
import { getSchema } from '@tiptap/core';

const extensions = docExtensions();
const schema = getSchema(extensions);
const markdown = markdownReader(extensions);
const open: Headless[] = [];
afterEach(() => open.splice(0).forEach((h) => h.close()));
function noteOf(md: string, doc = new Y.Doc()) {
	if (md) new MarkdownCopy(doc, schema).write(markdown.parse(md));
	const h = headless(doc, [FoundMarks]);
	open.push(h);
	return h;
}
const read = (h: Headless) => h.editor.getMarkdown().trim();
const ask = (text: string, matchCase = false, wholeWord = false) => ({
	text,
	matchCase,
	wholeWord
});
const found = (h: Headless, q = ask('tide')) => findIn(h.editor.state.doc, q);

describe('finding in a note', () => {
	const md =
		'# Tide\n\nThe tide, the Tides and *ti*de.\n\n| tide | b |\n| --- | --- |\n| a | low tide |\n\n```\ntide\n```';
	it('finds words in headings, tables, code and across bold and italics', () => {
		const h = noteOf(md);
		expect(found(h)).toHaveLength(7);
		expect(found(h, ask('Tide', true))).toHaveLength(2);
		expect(found(h, ask('tide', false, true))).toHaveLength(6);
		expect(found(h, ask(''))).toEqual([]);
	});

	it('takes what is typed as it is, and not as a pattern', () => {
		const h = noteOf('It cost $4.50 (or so), "really" don’t.');
		for (const words of ['$4.50', '(or', '"really"', "don't"])
			expect(found(h, ask(words)), words).toHaveLength(1);
		expect(found(h, ask('4.5.'))).toEqual([]);
	});

	it('tells where a picture is from words', () => {
		const h = noteOf('One ![x](/a/b) tide');
		const [m] = found(h);
		expect(h.editor.state.doc.textBetween(m.from, m.to)).toBe('tide');
	});

	it('marks them, and never in the document', () => {
		const h = noteOf('tide and tide');
		const before = Y.encodeStateAsUpdate(h.doc);
		markFound(h.editor, { found: found(h), current: 1 });
		markFound(h.editor, null);
		expect(Y.encodeStateAsUpdate(h.doc)).toEqual(before);
	});
});

describe('replacing in a note', () => {
	it('replaces every match and nothing else, in one step to undo', () => {
		const h = noteOf(
			'# The tide\n\nTide, *the tide* and **tide** tide.\n\n- [ ] tide\n- [x] ebb ![tide](/a/b)\n\n```\ntide tide\n```'
		);
		const before = read(h);
		h.editor.commands.setTextSelection(1);
		h.type('X');
		h.undo.undo();
		expect(replaceIn(h.editor, found(h), 'wave')).toBe(8);
		expect(read(h)).toBe(
			'# The wave\n\nwave, *the wave* and **wave** wave.\n\n- [ ] wave\n- [x] ebb ![tide](/a/b)\n\n```\nwave wave\n```'
		);
		h.undo.undo();
		expect(read(h)).toBe(before);
		h.undo.redo();
		expect(read(h)).toContain('*the wave* and **wave** wave');
	});

	it('is a step of its own, apart from what was typed right before it and after it', () => {
		const h = noteOf('tide');
		h.editor.commands.setTextSelection(5);
		h.type(' tide');
		replaceIn(h.editor, found(h), 'wave');
		h.editor.commands.setTextSelection(h.editor.state.doc.content.size - 1);
		h.type('!');
		expect(read(h)).toBe('wave wave!');
		h.undo.undo();
		expect(read(h)).toBe('wave wave');
		h.undo.undo();
		expect(read(h)).toBe('tide tide');
	});

	it('takes words out, and puts in ones that hold what was looked for', () => {
		const h = noteOf('tide and tide, tide');
		expect(replaceIn(h.editor, found(h), 'tide tide')).toBe(3);
		expect(read(h)).toBe('tide tide and tide tide, tide tide');
		replaceIn(h.editor, found(h, ask(' tide')), '');
		expect(read(h)).toBe('tide and,');
	});

	it('leaves the words between two matches as they are, with what someone else types there', () => {
		const h = noteOf('The tide goes out and the tide comes in');
		const there = new Y.Doc();
		Y.applyUpdate(there, Y.encodeStateAsUpdate(h.doc));
		const line = (doc: Y.Doc) =>
			(doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlText;
		const comment = Y.createRelativePositionFromTypeIndex(line(there), 'The tide goes'.length);
		line(there).insert('The tide goes out'.length, ' slowly');
		replaceIn(h.editor, found(h), 'water');
		Y.applyUpdate(h.doc, Y.encodeStateAsUpdate(there));
		expect(read(h)).toBe('The water goes out slowly and the water comes in');
		expect(Y.createAbsolutePositionFromRelativePosition(comment, h.doc)!.index).toBe(
			'The water goes'.length
		);
	});

	it('leaves alone what is no longer where it was', () => {
		const h = noteOf('tide');
		const old = found(h);
		h.editor.commands.setTextSelection(1);
		h.type('An ebb ');
		expect(replaceIn(h.editor, old, 'wave')).toBe(0);
		expect(read(h)).toBe('An ebb tide');
	});
});

it('shows a match with the words around it', () => {
	const line = `${'far '.repeat(30)}the tide goes ${'on '.repeat(30)}`;
	const at = line.indexOf('tide');
	const s = snippet(line, { from: at, to: at + 4 });
	expect(s.match).toBe('tide');
	expect(s.before).toMatch(/^…far .*the $/);
	expect(s.after).toMatch(/^ goes .*…$/);
});
