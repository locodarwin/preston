import { getSchema } from '@tiptap/core';
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap';
import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from '../docs/extensions';
import { fromBase64 } from './base64';
import { FRAGMENT } from './liveBody';
import { PlainDoc } from './plainDoc';

const schema = getSchema(docExtensions());
/** The paragraphs of a document, as the editor would draw them. */
const lines = (y: Y.Doc) => {
	const doc = yXmlFragmentToProseMirrorRootNode(y.getXmlFragment(FRAGMENT), schema);
	return Array.from({ length: doc.childCount }, (_, i) => {
		const p = doc.child(i);
		expect(p.type.name).toBe('paragraph');
		return p.textContent;
	});
};
const said = (y: Y.Doc) => lines(y).join('\n');
/** Applies what a document gives, and holds that nothing is left waiting for what never comes. */
const give = (doc: PlainDoc, ...to: Y.Doc[]) => {
	const row = doc.take();
	if (!row) return false;
	for (const y of to) {
		Y.applyUpdate(y, fromBase64(row));
		expect(y.store.pendingStructs).toBeNull();
		expect(y.store.pendingDs).toBeNull();
	}
	return true;
};

it('is the document the editor opens, a paragraph for each line', () => {
	const doc = new PlainDoc(4_294_967_295);
	const y = new Y.Doc();
	for (const text of [
		'T',
		'Tide',
		'Tide times',
		'Tide times\n',
		'Tide times\nLow at six. é 🌊 \t"<b>"'
	]) {
		doc.set(text);
		expect(give(doc, y)).toBe(true);
		expect(said(y)).toBe(text);
		expect(doc.text).toBe(text);
	}
	expect(give(doc, y)).toBe(false);
	doc.set('');
	give(doc, y);
	expect(y.getXmlFragment(FRAGMENT).length).toBe(0);
});

it('keeps up with any edits, however they are cut into rows', () => {
	let seed = 7;
	const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const pieces = ['a', 'b', 'a', '\n', ' ', 'é', '🌊', '🌋', 'aa\nbb', '\n\n', '\ud83c', 'word '];
	for (let run = 0; run < 150; run++) {
		const doc = new PlainDoc();
		const [y, late] = [new Y.Doc(), new Y.Doc()];
		let text = '';
		for (let step = 0; step < 40; step++) {
			const from = random(text.length + 1);
			const cut = random(3) ? 0 : random(text.length - from + 1);
			text =
				text.slice(0, from) +
				(random(4) ? pieces[random(pieces.length)] : '') +
				text.slice(from + cut);
			doc.set(text);
			if (random(3)) continue;
			give(doc, y, late);
			// Half a character is not text, for Yjs as for any other.
			expect(said(y)).toBe(text.toWellFormed());
		}
		give(doc, y);
		expect(said(y)).toBe(text.toWellFormed());
		// And as one row, which is what the server makes of them.
		const whole = new Y.Doc();
		Y.applyUpdate(whole, Y.encodeStateAsUpdate(y));
		expect(said(whole)).toBe(text.toWellFormed());
	}
});

it('merges with what someone else writes in the same note', () => {
	const doc = new PlainDoc();
	const [here, there] = [new Y.Doc(), new Y.Doc()];
	doc.set('The tide\nwas out');
	give(doc, here, there);
	const second = there.getXmlFragment(FRAGMENT).get(1) as Y.XmlElement;
	(second.get(0) as Y.XmlText).insert(7, ' by six');
	doc.set('The spring tide\nwas out\nand far');
	give(doc, here);
	Y.applyUpdate(here, Y.encodeStateAsUpdate(there));
	expect(lines(here)).toEqual(['The spring tide', 'was out by six', 'and far']);
});
