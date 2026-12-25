import { getSchema } from '@tiptap/core';
import type { Mark, Node as PNode } from '@tiptap/pm/model';
import { updateYFragment } from '@tiptap/y-tiptap';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { docExtensions } from '../docs/extensions';
import { random } from '../random';
import { FRAGMENT } from '../sync/liveBody';
import { movesOf } from './moves';
import { lineEdits, writeText } from './write';
import { readText } from './ytext';

const schema = getSchema(docExtensions());
const {
	paragraph,
	heading,
	image,
	hardBreak,
	bulletList,
	listItem,
	blockquote,
	doc: text
} = schema.nodes;
const p = (...inside: (string | PNode)[]) =>
	paragraph.create(
		null,
		inside.filter(Boolean).map((x) => (typeof x === 'string' ? schema.text(x) : x))
	);
const of = (...blocks: PNode[]) => text.create(null, blocks);

const docOf = (now: PNode) => {
	const doc = new Y.Doc();
	writeText(doc.getXmlFragment(FRAGMENT), now);
	return doc;
};
const fragOf = (doc: Y.Doc) => doc.getXmlFragment(FRAGMENT);
const read = (doc: Y.Doc) => of(...readText(fragOf(doc), schema));
const copy = (doc: Y.Doc) => {
	const out = new Y.Doc();
	Y.applyUpdate(out, Y.encodeStateAsUpdate(doc));
	return out;
};
const meet = (a: Y.Doc, b: Y.Doc) => {
	const [toA, toB] = [
		Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)),
		Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
	];
	Y.applyUpdate(a, toA);
	Y.applyUpdate(b, toB);
};
const says = (doc: Y.Doc) => {
	const s = read(doc);
	return s.textBetween(0, s.content.size, '|', '\n');
};

/** What a document has noted of its letters, alone. */
function notesOf(doc: Y.Doc): Y.Doc {
	const out = new Y.Doc();
	out.clientID = doc.clientID;
	const all = out.getMap('notes');
	movesOf(fragOf(doc)).forEach((move, key) => out.transact(() => void all.set(key, move)));
	return out;
}

describe('writing a text', () => {
	/** A text of anything the editor holds, by chance. */
	function chance(r: () => number): PNode {
		const pick = <T>(list: T[]) => list[Math.floor(r() * list.length)];
		const marks = (): Mark[] => {
			const out: Mark[] = [];
			if (r() < 0.2) out.push(schema.marks.bold.create());
			if (r() < 0.2) out.push(schema.marks.italic.create());
			if (r() < 0.15)
				out.push(schema.marks.link.create({ href: `https://example.com/${pick([1, 2])}` }));
			return out;
		};
		const line = () => {
			const out: PNode[] = [];
			for (let n = Math.floor(r() * 5); n > 0; n--)
				out.push(
					r() < 0.1
						? image.create({ src: `/a/${pick([1, 2])}`, alt: 'x' })
						: r() < 0.1
							? hardBreak.create()
							: schema.text(pick(['one', 'on', ' the', ' then', 'e', ' ', '“so”']), marks())
				);
			return out;
		};
		const block = (deep = 0): PNode => {
			const what = r();
			if (what < 0.1) return heading.create({ level: pick([2, 3]) }, line());
			if (what < 0.26 && !deep)
				return bulletList.create(
					null,
					Array.from({ length: 1 + Math.floor(r() * 3) }, () => listItem.create(null, p(...line())))
				);
			if (what < 0.32 && !deep) return blockquote.create(null, [block(1), block(1)]);
			return p(...line());
		};
		return of(...Array.from({ length: 1 + Math.floor(r() * 5) }, () => block()));
	}

	it('leaves the document saying what the editor does: marks, links, pictures, lists and all', () => {
		const r = random(4);
		for (let i = 0; i < 400; i++) {
			const doc = docOf(chance(r));
			for (let j = 0; j < 4; j++) {
				const old = read(doc);
				let now = chance(r);
				// As often a change to a part of it.
				if (r() < 0.6) {
					const at = Math.floor(r() * (old.childCount + 1));
					const blocks = [...old.children];
					blocks.splice(at, Math.floor(r() * 2), ...(r() < 0.6 ? [now.child(0)] : []));
					now = of(...(blocks.length ? blocks : [p()]));
				}
				writeText(fragOf(doc), now);
				expect(read(doc).toJSON()).toEqual(now.toJSON());
				const before = Y.encodeStateVector(doc);
				writeText(fragOf(doc), now);
				expect(Y.encodeStateVector(doc)).toEqual(before);
			}
		}
	});

	it('names every mark once, so that no two of a kind are on the same words', () => {
		for (const type of Object.values(schema.marks)) expect(type.excludes(type)).toBe(true);
	});

	it('shares no letters between a word and the one written over it', () => {
		const a = docOf(of(p('north wind')));
		const b = copy(a);
		writeText(fragOf(a), of(p('south wind')));
		writeText(fragOf(b), of(p('norther wind')));
		meet(a, b);
		expect(says(a)).toBe(says(b));
		// The usual binding leaves "souther": a word that neither wrote.
		expect(says(a)).toMatch(/^(ersouth|souther) wind$|^south ?er wind$/);
	});

	it('splits a paragraph without a letter of one half in the other', () => {
		for (const [one, two] of [
			['(a) x', '(b) y'],
			['', '(b) y'],
			['the', 'theory']
		]) {
			const a = docOf(of(p(one + two)));
			const b = copy(a);
			const text = (fragOf(a).get(0) as Y.XmlElement).get(0);
			writeText(fragOf(a), of(p(one), p(two)));
			// The paragraph that has the most of it is still the same one, with its own letters.
			const kept = fragOf(a)
				.toArray()
				.find((el) => (el as Y.XmlElement).get(0) === text)!;
			const at = fragOf(a).toArray().indexOf(kept);
			fragOf(b).delete(0, 1);
			meet(a, b);
			expect(says(a)).toBe(at === 0 ? two : one);
		}
	});

	it('leaves someone else’s words and caret where they were when a paragraph is split', () => {
		const a = docOf(of(p('The tide was out and the boats lay over.')));
		const b = copy(a);
		const text = (fragOf(b).get(0) as Y.XmlElement).get(0) as Y.XmlText;
		text.insert(9, 'far ');
		const caret = Y.createRelativePositionFromTypeIndex(text, 13);
		writeText(fragOf(a), of(p('The tide was out and'), p('the boats lay over.')));
		meet(a, b);
		expect(says(a)).toBe('The tide far was out and|the boats lay over.');
		expect(Y.createAbsolutePositionFromRelativePosition(caret, b)).toMatchObject({ index: 13 });
	});

	it('formats words without writing them again', () => {
		const a = docOf(of(p('One two three.')));
		const b = copy(a);
		const bold = schema.text('two', [schema.marks.bold.create()]);
		writeText(fragOf(a), of(p('One ', bold, ' three.')));
		((fragOf(b).get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(5, 'X');
		meet(a, b);
		expect(says(a)).toBe('One tXwo three.');
	});

	it('takes no more room than the usual binding', () => {
		const r = random(12);
		const sizes = [0, 0];
		const ways = [
			(doc: Y.Doc, now: PNode) => writeText(fragOf(doc), now),
			(doc: Y.Doc, now: PNode) =>
				updateYFragment(doc, fragOf(doc), now, { mapping: new Map(), isOMark: new Map() })
		];
		const docs = ways.map(() => docOf(of(p('Start.'))));
		// The same number for each: it counts in the size.
		for (const d of docs) d.clientID = 4_000_000_001;
		docs.forEach((d, i) => d.on('update', (u: Uint8Array) => (sizes[i] += u.length)));
		let cuts = 0;
		const lines = ['Start.'];
		// Mostly words put in and lines cut in two, now and then joined or taken out.
		for (let i = 0; i < 1500; i++) {
			const at = Math.floor(r() * lines.length);
			const words = lines[at].split(' ');
			const w = Math.floor(r() * (words.length + 1));
			const what = r();
			if (what < 0.8)
				words.splice(w, 0, ['the', 'tide', 'went', 'over', 'there'][Math.floor(r() * 5)]);
			lines[at] = words.join(' ');
			if (what > 0.8 && what < 0.95) cuts++;
			if (what > 0.8 && what < 0.9)
				lines.splice(at, 1, words.slice(0, w).join(' '), words.slice(w).join(' '));
			else if (what > 0.9 && what < 0.95 && at) lines.splice(at - 1, 2, lines[at - 1] + lines[at]);
			else if (what > 0.95) lines[at] = words.slice(w).join(' ');
			const now = of(...lines.map((l) => (l ? p(l) : p())));
			docs.forEach((d, k) => d.transact(() => ways[k](d, now)));
		}
		expect(says(docs[0])).toBe(says(docs[1]));
		const whole = docs.map((d) => Y.encodeStateAsUpdate(d).length);
		// Which letter went where, that the usual binding notes only from an editor (moves.ts).
		const notes = Y.encodeStateAsUpdate(notesOf(docs[0])).length;
		expect(notes / cuts).toBeLessThan(600);
		sizes[0] -= notes;
		whole[0] -= notes;
		console.info('updates in bytes, ours and the usual:', sizes, 'whole:', whole);
		expect(sizes[0]).toBeLessThan(sizes[1] * 1.15);
		expect(whole[0]).toBeLessThan(whole[1] * 1.15);
	});
});

describe('a long text', () => {
	const line = (i: number) => `Line ${i} of a long text`;
	const said = (n: number) =>
		['Yes.', 'No.', 'Yes, yes. 🙂', '', 'The tide'][(n * n + (n >> 3)) % 5];
	/** Has one write a text while another types at the end of a line of it, and gives what comes of it. */
	function meanwhile(was: string[], now: string[], at: number) {
		const a = docOf(of(...was.map((l) => p(l))));
		const b = copy(a);
		const el = fragOf(b).get(at) as Y.XmlElement;
		if (!el.length) el.insert(0, [new Y.XmlText()]);
		const text = el.get(0) as Y.XmlText;
		text.insert(text.length, ' BEN');
		writeText(fragOf(a), of(...now.map((l) => p(l))));
		meet(a, b);
		expect(says(a)).toBe(says(b));
		return says(a).split('|');
	}

	it.each([
		['its own words in each line', line],
		['the same few words again and again', said]
	])('keeps what someone types in its line, far from two changes: %s', (_, say) => {
		for (const [count, at] of [
			[260, 150],
			[1000, 501],
			[1000, 804]
		]) {
			const was = Array.from({ length: count }, (_, i) => say(i));
			const now = [...was];
			now.splice(count - 9, 1, 'Else');
			now.splice(5, 0, 'New one', 'New two');
			const both = [...now];
			both[at + 2] += ' BEN';
			expect(meanwhile(was, now, at)).toEqual(both);
			// And with one taken out before it.
			now.splice(5, 3);
			const less = [...now];
			less[at - 1] += ' BEN';
			expect(meanwhile(was, now, at)).toEqual(less);
		}
	});

	it('is written in a moment, of 5,000 paragraphs', () => {
		for (const say of [line, said]) {
			const was = Array.from({ length: 5000 }, (_, i) => say(i));
			const doc = docOf(of(...was.map((l) => p(l))));
			const now = [...was];
			now.splice(4990, 1, 'Else');
			now.splice(5, 0, 'New one');
			const start = performance.now();
			writeText(fragOf(doc), of(...now.map((l) => p(l))));
			// Far less than this: it is here for what takes a time that grows with the square.
			expect(performance.now() - start).toBeLessThan(2000);
			expect(says(doc).split('|')).toEqual(now);
		}
	});
});

describe('the edits to a line', () => {
	const done = (a: string, b: string, change: { from: number; to: number } | null = null) =>
		lineEdits(a, b, change).map((h) => [a.slice(h.fromA, h.toA), b.slice(h.fromB, h.toB), h.fromA]);

	it('are where the typing was, when that is known', () => {
		expect(done('the ', 'the the ', { from: 0, to: 4 })).toEqual([['', 'the ', 0]]);
		expect(done('the ', 'the the ', { from: 4, to: 8 })).toEqual([['', 'the ', 4]]);
		expect(done('south', 'sails', { from: 0, to: 5 })).toEqual([['south', 'sails', 0]]);
	});

	it('are whole words otherwise', () => {
		expect(done('a north wind', 'a south wind')).toEqual([['north', 'south', 2]]);
		expect(done('he then left', 'he thinly left')).toEqual([['then', 'thinly', 3]]);
		expect(done('one two', 'one, two')).toEqual([['', ',', 3]]);
		expect(done('He saw. She saw.', 'She saw.')).toEqual([['He saw. ', '', 0]]);
	});
});
