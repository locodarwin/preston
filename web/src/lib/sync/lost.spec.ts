import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { write } from '../random';
import { FRAGMENT } from './liveBody';
import { receive, wordsAdded } from './lost';

const make = (lines: string[]) => {
	const doc = new Y.Doc();
	write(doc, lines);
	return doc;
};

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

	it('are what was typed in a page already in the trash', () => {
		const [a, b] = pair();
		line(b, 0).insert(0, 'late ');
		line(b, 1).insert(0, 'more ');
		// This one is in a paragraph that was deleted before the page was.
		a.getXmlFragment(FRAGMENT).delete(1, 1);
		const before = Y.encodeStateAsUpdate(a);
		expect(wordsAdded(a, news(b, a))).toMatchObject([{ text: 'late \nmore ' }]);
		expect(Y.encodeStateAsUpdate(a)).toEqual(before);
	});
});
