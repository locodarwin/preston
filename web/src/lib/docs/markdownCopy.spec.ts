import { getSchema, type JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { FRAGMENT } from '../sync/liveBody';
import { docExtensions } from './extensions';
import { MarkdownCopy, placeIn, putTogether } from './markdownCopy';
import { noteUndo } from './undo';

const extensions = docExtensions();
const schema = getSchema(extensions);
const markdown = new MarkdownManager({ extensions });
const parse = (md: string) => markdown.parse(md) as JSONContent;
const read = (y: Y.Doc) =>
	markdown.serialize(yXmlFragmentToProsemirrorJSON(y.getXmlFragment(FRAGMENT))).trim();

function noteOf(md: string) {
	const y = new Y.Doc();
	new MarkdownCopy(y, schema).write(parse(md));
	return y;
}
const isLine = (x: unknown) => x instanceof Y.XmlElement && x.nodeName === 'paragraph';
/** Has two devices' notes say the same, as sync does. */
function sync(a: Y.Doc, b: Y.Doc) {
	Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
}

describe("a note's Markdown view", () => {
	it('writes the note', () => {
		const md = '# Plan\n\n- one\n- two\n\n**Bold** words';
		expect(read(noteOf(md))).toBe(md);
		expect(read(noteOf(''))).toBe('');
	});

	it('gives an empty line its text, for two who begin in it at once to share', () => {
		const y = noteOf('| Kind | Found |\n| --- | --- |\n| Crab |  |');
		const lines = [...y.getXmlFragment(FRAGMENT).createTreeWalker(isLine)] as Y.XmlElement[];
		expect(lines.map((x) => x.length)).toEqual(lines.map(() => 1));
		expect(lines.length).toBeGreaterThan(3);
	});

	it('leaves in what came from elsewhere since its text was read', () => {
		const here = noteOf('Before.');
		const view = new MarkdownCopy(here, schema);
		const there = new Y.Doc();
		sync(here, there);
		new MarkdownCopy(there, schema).write(parse('Before.\n\nFrom elsewhere.'));
		sync(here, there);
		view.write(parse('Before. More.'));
		view.write(parse('Before. More. And more.'));
		expect(read(here)).toBe('Before. More. And more.\n\nFrom elsewhere.');
		sync(here, there);
		expect(read(there)).toBe(read(here));
	});

	it('takes out what was taken out in it, and nothing else', () => {
		const here = noteOf('One.\n\nTwo.\n\nThree.');
		const view = new MarkdownCopy(here, schema);
		new MarkdownCopy(here, schema).write(parse('One.\n\nTwo.\n\nThree. Four.'));
		view.write(parse('One.\n\nThree.'));
		expect(read(here)).toBe('One.\n\nThree. Four.');
		// A paragraph deleted whole goes with what was written in it meanwhile, as in the editor.
		view.write(parse('One.'));
		expect(read(here)).toBe('One.');
	});

	it('is one edit to undo', () => {
		const here = noteOf('Before.');
		const undo = noteUndo(here.getXmlFragment(FRAGMENT));
		new MarkdownCopy(here, schema).write(parse('Before. More.'));
		undo.undo();
		expect(read(here)).toBe('Before.');
	});

	it('loses no word that anyone writes, whoever writes when', () => {
		let seed = 11;
		const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const START =
			'# Plan\n\nThe harbor at dawn.\n\n- nets\n- ropes\n- lamps\n\n> A quiet word.\n\nThe *last* boat.';
		for (let round = 0; round < 60; round++) {
			// Two windows with the Markdown view open, and the text each shows.
			const docs = [noteOf(START), new Y.Doc()];
			sync(docs[0], docs[1]);
			const views = docs.map((d) => new MarkdownCopy(d, schema));
			const texts = docs.map(read);
			const wrote: string[] = [];
			for (let step = 0; step < 40; step++) {
				const who = rnd(2);
				const what = rnd(16);
				if (what < 4) sync(docs[0], docs[1]);
				else if (what < 7) {
					// Its text is read again, as when nothing typed is waiting.
					views[who].catchUp();
					texts[who] = read(docs[who]);
				} else {
					// A word, or now and then a paragraph, somewhere in the text.
					const word = `new${round}x${step}y`;
					wrote.push(word);
					const lines = texts[who].split('\n');
					const at = rnd(lines.length);
					if (lines[at] === '') lines.splice(at, 0, '', word);
					else lines[at] += ` ${word}`;
					texts[who] = lines.join('\n');
					views[who].write(parse(texts[who]));
				}
			}
			sync(docs[0], docs[1]);
			sync(docs[0], docs[1]);
			const end = read(docs[0]);
			expect(read(docs[1])).toBe(end);
			for (const word of wrote) expect(end.split(word).length, `${word} in ${end}`).toBe(2);
			for (const word of ['harbor', 'nets', 'ropes', 'lamps', 'quiet', 'last'])
				expect(end.split(word).length).toBe(2);
		}
	});
});

describe('a text kept whole', () => {
	it('has what both did to it at once', () => {
		const merged = (base: string, mine: string, theirs: string) =>
			markdown.serialize(putTogether(schema, parse(base), parse(mine), parse(theirs))).trim();
		expect(merged('## Who\n\n## Voice', '## Who\n\nMine.\n\n## Voice', '## Who\n\n## Speech')).toBe(
			'## Who\n\nMine.\n\n## Speech'
		);
		expect(merged('One', 'One', 'Two')).toBe('Two');
		expect(merged('', 'Mine', '')).toBe('Mine');
	});
});

describe('the cursor when the text is read again', () => {
	it('stays by its words', () => {
		expect(placeIn('One two', 'One two three', 3)).toBe(3);
		expect(placeIn('One two', 'Zero. One two', 7)).toBe(13);
		expect(placeIn('One two', 'One, one and a half, two', 7)).toBe(24);
		expect(placeIn('One two', 'One two', 5)).toBe(5);
		// In words that are gone: where they were.
		expect(placeIn('One two three', 'One three', 6)).toBe(5);
	});
});
