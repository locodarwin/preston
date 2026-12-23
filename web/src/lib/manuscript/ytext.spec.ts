import { getSchema } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { receive, wordsAdded } from './lost';
import { random, write } from './sample';
import { bookExtensions } from './schema';
import { FRAGMENT } from './source';
import { blocksOf, editSection, fromRelative, hunks, readSection, toRelative } from './ytext';

const schema = getSchema(bookExtensions());
const make = (lines: string[]) => {
	const doc = new Y.Doc();
	write(doc, lines);
	return doc;
};
const section = (doc: Y.Doc) =>
	schema.nodes.section.create({ id: 's' }, readSection(doc.getXmlFragment(FRAGMENT), schema));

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

describe('editSection', () => {
	it('moves nothing it does not have to', () => {
		const doc = make(['One two three.', 'Four.', 'Five.']);
		const frag = doc.getXmlFragment(FRAGMENT);
		const was = section(doc);
		const drawn = blocksOf(frag).map((el, i) => ({ el, nodes: [was.child(i)] }));
		const state = EditorState.create({ doc: schema.topNodeType.create(null, [was]) });
		const first = frag.get(0) as Y.XmlElement;
		(first.get(0) as Y.XmlText).insert(3, 'X');
		frag.delete(1, 1);
		const tr = state.tr;
		editSection(tr, 1, was, drawn, frag, (el) => el === first, schema);
		expect(tr.doc.firstChild!.eq(section(doc))).toBe(true);
		// A place after "three" goes along with it.
		expect(tr.mapping.map(12)).toBe(13);
		expect(tr.doc.firstChild!.child(1)).toBe(was.child(2));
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
		expect(section(doc).textBetween(0, section(doc).content.size, '|')).toBe('Fine.|Kept.');
		expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
	});

	it('is never empty', () => {
		expect(section(new Y.Doc()).childCount).toBe(1);
	});
});

describe('places', () => {
	it('come back to where they were, and follow the words', () => {
		const doc = make(['One *two* three.', 'Four.']);
		const frag = doc.getXmlFragment(FRAGMENT);
		const s = section(doc);
		for (let pos = 1; pos < s.content.size; pos++) {
			if (!s.resolve(pos).parent.isTextblock) continue;
			expect(fromRelative(s, frag, toRelative(s, frag, pos)!)).toBe(pos);
		}
		const at = toRelative(s, frag, 6)!;
		((frag.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'abc');
		expect(fromRelative(section(doc), frag, at)).toBe(9);
	});
});

describe('words with nowhere to go', () => {
	const pair = () => {
		const a = make(['Stays.', 'Goes.']);
		const b = new Y.Doc();
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
		return [a, b];
	};
	const line = (d: Y.Doc, i: number) =>
		(d.getXmlFragment(FRAGMENT).get(i) as Y.XmlElement).get(0) as Y.XmlText;
	const news = (from: Y.Doc, to: Y.Doc) => Y.encodeStateAsUpdate(from, Y.encodeStateVector(to));

	it('are found by both, whichever comes first, under one key', () => {
		const [a, b] = pair();
		line(b, 1).insert(0, 'unseen ');
		a.getXmlFragment(FRAGMENT).delete(1, 1);
		const [toA, toB] = [news(b, a), news(a, b)];
		const atA = receive(a, toA, null);
		const atB = receive(b, toB, null);
		expect(atA).toMatchObject([{ text: 'unseen ', client: b.clientID, arrived: true }]);
		expect(atB).toMatchObject([{ text: 'unseen ', client: b.clientID, arrived: false }]);
		expect(atA[0].key).toBe(atB[0].key);
	});

	it('are not what someone deleted on purpose', () => {
		const [a, b] = pair();
		line(b, 1).insert(0, 'seen ');
		receive(a, news(b, a), null);
		a.getXmlFragment(FRAGMENT).delete(1, 1);
		line(b, 0).insert(0, 'typed');
		line(b, 0).delete(0, 5);
		expect(receive(b, news(a, b), null)).toEqual([]);
		expect(receive(a, news(b, a), null)).toEqual([]);
	});

	it('are whole, though only part of one was typed', () => {
		const [a, b] = pair();
		// "Goes." made "Forgoes often."
		line(b, 1).delete(0, 1);
		line(b, 1).insert(0, 'Forg');
		line(b, 1).insert(7, ' often');
		a.getXmlFragment(FRAGMENT).delete(1, 1);
		expect(receive(b, news(a, b), null)).toMatchObject([{ text: 'Forgoes often' }]);
	});

	it('come in the order they stood in, not that they were typed in', () => {
		const [a, b] = pair();
		line(b, 1).insert(5, ' helo');
		line(b, 1).insert(9, 'l');
		line(b, 1).insert(0, 'It ');
		a.getXmlFragment(FRAGMENT).delete(1, 1);
		const [toA, toB] = [news(b, a), news(a, b)];
		const atB = receive(b, toB, null);
		expect(atB.map((d) => d.text)).toEqual(['It hello']);
		const atA = receive(a, toA, null);
		expect(atA.map((d) => d.text)).toEqual([' hello', 'It ']);
		expect(atA[0].key).toBe(atB[0].key);
	});

	it('are what was typed in a section already in the trash', () => {
		const [a, b] = pair();
		line(b, 0).insert(0, 'late ');
		line(b, 1).insert(0, 'more ');
		// This one is in a paragraph that was deleted before the section was.
		a.getXmlFragment(FRAGMENT).delete(1, 1);
		const before = Y.encodeStateAsUpdate(a);
		expect(wordsAdded(a, news(b, a))).toMatchObject([{ text: 'late \nmore ' }]);
		expect(Y.encodeStateAsUpdate(a)).toEqual(before);
	});
});
