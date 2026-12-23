import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { random, write } from '../../random';
import { FRAGMENT } from '../../sync/liveBody';
import { noteSchema } from './read';
import { hunks, readText } from './ytext';

const make = (lines: string[]) => {
	const doc = new Y.Doc();
	write(doc, lines);
	return doc;
};
const read = (doc: Y.Doc) =>
	readText(doc.getXmlFragment(FRAGMENT), noteSchema()).map((b) => b.textContent);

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
