import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { toBase64 } from '../sync/docs';
import { FRAGMENT } from '../sync/liveBody';
import { Shelf, typingOf } from './keep';
import { join, typedText } from './read';
import { recoveredDB, type Recovered } from './store';

/** Someone's document, and each change to it as the row it goes out as. */
function person(from: string[] = []) {
	const doc = new Y.Doc();
	for (const u of from)
		Y.applyUpdate(
			doc,
			Uint8Array.from(atob(u), (c) => c.charCodeAt(0))
		);
	const rows: string[] = [];
	doc.on('update', (u: Uint8Array) => rows.push(toBase64(u)));
	const text = doc.getXmlFragment(FRAGMENT);
	const say = (words: string) => {
		const p = new Y.XmlElement('paragraph');
		const t = new Y.XmlText();
		t.insert(0, words);
		p.insert(0, [t]);
		text.push([p]);
		return t;
	};
	return { doc, rows, text, say };
}

describe('what typing added', () => {
	it('is the paragraphs that are new or changed, and none of the rest', () => {
		const a = person();
		a.say('The tide was out.');
		const second = a.say('Nobody spoke');
		const saved = [...a.rows];
		second.insert(second.length, ' of the boat.');
		a.say('It was gone.');
		expect(typedText(saved, a.rows.slice(saved.length))).toBe(
			'Nobody spoke of the boat.\n\nIt was gone.'
		);
	});

	it('is nothing when words were only taken out with their paragraph', () => {
		const a = person();
		a.say('One.');
		a.say('Two.');
		const saved = [...a.rows];
		a.text.delete(1, 1);
		expect(typedText(saved, a.rows.slice(saved.length))).toBe('');
	});

	it('keeps words that build on typing the device no longer has', () => {
		const a = person();
		const line = a.say('First, ');
		const saved = a.rows.length;
		line.insert(line.length, 'and then more.');
		// The row that made the paragraph is missing.
		expect(typedText([], a.rows.slice(saved))).toBe('and then more.');
	});

	it('keeps words typed in a paragraph someone else deleted', () => {
		const a = person();
		const line = a.say('Morning');
		const saved = [...a.rows];
		const b = person(saved);
		b.text.delete(0, 1);
		line.insert(line.length, ' fog on the water');
		expect(typedText([...saved, ...b.rows], a.rows.slice(saved.length))).toBe(' fog on the water');
	});

	it('keeps an edit it cannot read as it was stored', () => {
		expect(typedText([], ['not an update'])).toBe('not an update');
	});
});

describe('text recovered from one place twice', () => {
	const made = (text: string, over: Partial<Recovered> = {}): Recovered => ({
		n: 1,
		user: 'u',
		ws: 'w',
		key: 'note:s',
		kind: 'note',
		name: 'The harbor',
		where: 'Low Water',
		at: '2026-12-21T10:00:00.000Z',
		why: 'Refused.',
		parts: [{ label: 'Text', text }],
		ops: ['a'],
		updates: [],
		...over
	});

	it('is one when the later holds all of the earlier', () => {
		const both = join(made('The tide'), made('The tide was out.', { ops: ['b'], n: 2 }));
		expect(both).toMatchObject({
			n: 1,
			parts: [{ label: 'Text', text: 'The tide was out.' }],
			ops: ['a', 'b']
		});
	});

	it('stays two when either would lose words', () => {
		expect(join(made('The tide was out.'), made('A gull called.'))).toBeNull();
	});

	it('gathers what is under other names', () => {
		const title = made('', { parts: [{ label: 'Title', text: 'The harbor' }] });
		expect(join(title, made('The tide'))?.parts.map((p) => p.label)).toEqual(['Title', 'Text']);
	});

	it('stays two when each has another file', () => {
		const file = (bytes: string) => ({ file: { name: 'a.svg', mime: 'image/svg+xml', bytes } });
		expect(join(made('Shed', file('<a/>')), made('Shed', file('<b/>')))).toBeNull();
		expect(join(made('Shed'), made('Shed', file('<b/>')))?.file?.bytes).toBe('<b/>');
	});
});

it('what two tabs keep at once is kept once', async () => {
	const [one, other] = [await Shelf.of('ada'), await Shelf.of('ada')];
	const typing = { op: 'restored:e:note:s:1', at: '', typed: 'AAA=', rows: [], why: '' };
	expect(await one.add([typingOf(one, 'w', 's', typing)])).toBe(1);
	expect(await other.add([typingOf(other, 'w', 's', typing)])).toBe(0);
	expect(await recoveredDB.texts.count()).toBe(1);
});
