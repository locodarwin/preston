import { getSchema } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from '../docs/extensions';
import { random, write } from '../random';
import { FRAGMENT } from '../sync/liveBody';
import { writeText } from './write';
import { blocksOf, editText, fromRelative, hunks, readText, toRelative } from './ytext';

const schema = getSchema(docExtensions());

const make = (lines: string[]) => {
	const doc = new Y.Doc();
	write(doc, lines);
	return doc;
};
/** A text as the node the editor holds it in. */
const node = (doc: Y.Doc) =>
	schema.topNodeType.create(null, readText(doc.getXmlFragment(FRAGMENT), schema));
const read = (doc: Y.Doc) =>
	readText(doc.getXmlFragment(FRAGMENT), schema).map((b) => b.textContent);

describe('hunks', () => {
	it('turn one list into the other, by the fewest changes', () => {
		const r = random(9);
		for (let i = 0; i < 300; i++) {
			const list = () => Array.from({ length: Math.floor(r() * 12) }, () => Math.floor(r() * 4));
			const [a, b] = [list(), list()];
			const out: number[] = [...a];
			for (const h of hunks(a, b).reverse())
				out.splice(h.fromA, h.toA - h.fromA, ...b.slice(h.fromB, h.toB));
			expect(out).toEqual(b);
		}
		expect(hunks([1, 2, 3, 4], [1, 9, 3, 4, 5])).toHaveLength(2);
	});
});

describe('editText', () => {
	it('moves nothing it does not have to', () => {
		const doc = make(['One two three.', 'Four.', 'Five.']);
		const frag = doc.getXmlFragment(FRAGMENT);
		const was = node(doc);
		const drawn = blocksOf(frag).map((el, i) => ({ el, nodes: [was.child(i)] }));
		const state = EditorState.create({ doc: was });
		const first = frag.get(0) as Y.XmlElement;
		(first.get(0) as Y.XmlText).insert(3, 'X');
		frag.delete(1, 1);
		const tr = state.tr;
		editText(tr, 0, was, drawn, frag, (el) => el === first, schema);
		expect(tr.doc.eq(node(doc))).toBe(true);
		// A place after "three" goes along with it.
		expect(tr.mapping.map(11)).toBe(12);
		expect(tr.doc.child(1)).toBe(was.child(2));
	});

	it('draws a change to two places deep in one block, a fold in columns and a quote beside it', () => {
		const p = (text = '') => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
		const box = (type: string, ...content: object[]) => ({ type, content });
		const title = { type: 'foldTitle' };
		const columns = (...all: object[]) => box('columns', ...all.map((x) => box('column', x)));
		const note = (last: string, ...quoted: object[]) => {
			const inner = box('fold', title, columns(p(), p(last)));
			const fold = box('fold', title, columns(p('Pier'), inner, box('blockquote', ...quoted)));
			return schema.nodeFromJSON(box('doc', fold));
		};
		const doc = new Y.Doc();
		const frag = doc.getXmlFragment(FRAGMENT);
		writeText(frag, note('', p()));
		const was = node(doc);
		const drawn = blocksOf(frag).map((el, i) => ({ el, nodes: [was.child(i)] }));
		const now = note('Rope', { type: 'heading', content: [{ type: 'text', text: 'Tide' }] }, p());
		writeText(frag, now);
		const { tr } = EditorState.create({ doc: was });
		editText(tr, 0, was, drawn, frag, () => true, schema);
		expect(tr.doc.toJSON()).toEqual(now.toJSON());
	});
});

describe('reading a document', () => {
	it('keeps the words of what the editor cannot hold, and the document as it was', () => {
		const doc = make(['Fine.']);
		const frag = doc.getXmlFragment(FRAGMENT);
		const odd = new Y.XmlElement('mystery');
		const text = new Y.XmlText();
		text.insert(0, 'Kept.');
		odd.insert(0, [text]);
		frag.push([odd]);
		const before = Y.encodeStateAsUpdate(doc);
		expect(read(doc)).toEqual(['Fine.', 'Kept.']);
		expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
	});
});

describe('places', () => {
	it('come back to where they were, and follow the words', () => {
		const doc = make(['One *two* three.', 'Four.']);
		const frag = doc.getXmlFragment(FRAGMENT);
		const s = node(doc);
		for (let pos = 1; pos < s.content.size; pos++) {
			if (!s.resolve(pos).parent.isTextblock) continue;
			expect(fromRelative(s, frag, toRelative(s, frag, pos)!)).toBe(pos);
		}
		const at = toRelative(s, frag, 6)!;
		((frag.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'abc');
		expect(fromRelative(node(doc), frag, at)).toBe(9);
	});
});
