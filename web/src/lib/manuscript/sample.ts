// A made-up book for the tests and the harness: a prologue, parts of
// chapters of scenes, an interlude, an epilogue and pages around them. The
// same seed always writes the same book.
import * as Y from 'yjs';
import type { SectionRole } from '../book/types';
import { Hub, MemorySource } from './memory';
import { FRAGMENT, type SectionPlace } from './source';

export function random(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const WORDS =
	'the a of and to in was that her his it with for had on as at but not from they were she he there been one all would when who out so up into them then some what could time over only other than its two now like after down through back before where long little even own still way last night door light house river road water window hand voice winter morning stone salt paper lamp boat harbor letter bridge garden silver quiet cold slowly again nothing nobody somewhere between against under behind across'.split(
		' '
	);
/** One that comes up about 470 times in 200,000 words. */
const RARE = 'Wendeline';
const NAMES = ['Maren', 'Tobias', 'Ilse', 'Corvin', 'Hanne', 'Oskar'];

function sentence(r: () => number): string {
	const n = 5 + Math.floor(r() * 16);
	const words: string[] = [];
	for (let i = 0; i < n; i++)
		words.push(
			r() < 0.045
				? r() < 0.05
					? RARE
					: NAMES[Math.floor(r() * NAMES.length)]
				: WORDS[Math.floor(r() * WORDS.length)]
		);
	words[0] = words[0][0].toUpperCase() + words[0].slice(1);
	if (n > 11) words[Math.floor(n / 2)] += ',';
	return words.join(' ') + (r() < 0.08 ? '?' : '.');
}

/** Paragraphs of about this many words together. */
export function prose(r: () => number, words: number): string[] {
	const out: string[] = [];
	let left = words;
	while (left > 0) {
		const speech = r() < 0.3;
		const lines: string[] = [];
		for (let i = speech ? 1 : 2 + Math.floor(r() * 5); i > 0; i--) lines.push(sentence(r));
		const text = speech ? `\u201c${lines.join(' ')}\u201d` : lines.join(' ');
		out.push(text);
		left -= text.split(' ').length;
	}
	return out;
}

/** Writes paragraphs at the end of a section's document. *Words* between asterisks are italic. */
export function write(doc: Y.Doc, paragraphs: string[]) {
	doc.transact(() => {
		const frag = doc.getXmlFragment(FRAGMENT);
		frag.insert(
			frag.length,
			paragraphs.map((p) => {
				const el = new Y.XmlElement('paragraph');
				const text = new Y.XmlText();
				const parts = p.split('*');
				text.applyDelta(
					parts.flatMap((s, i) =>
						s ? [i % 2 ? { insert: s, attributes: { italic: {} } } : { insert: s }] : []
					)
				);
				el.insert(0, [text]);
				return el;
			})
		);
	});
}

/** Puts sections in a book, one after another. */
export class Writer {
	#last = new Map<string | null, string>();
	constructor(readonly source: MemorySource) {}

	add(
		kind: 'part' | 'chapter' | 'scene' | 'matter',
		parentId: string | null,
		title: string,
		text: string[] = [],
		more: { role?: SectionRole; numbered?: boolean; included?: boolean } = {}
	): string {
		const place: SectionPlace = {
			parentId,
			before: this.#last.get(parentId) ?? null,
			after: null
		};
		const id = this.source.create({ kind, title, ...more }, place);
		this.#last.set(parentId, this.source.sections().find((s) => s.id === id)!.sortKey);
		if (text.length) write(this.source.doc(id)!, text);
		return id;
	}
}

/** A book of about this many words, 60 chapters of four scenes to 200,000. */
export function sampleBook(words = 200_000, seed = 20): Hub {
	const hub = new Hub();
	const author = hub.join({ id: 'sample', name: 'Sample', color: 'gray' });
	const r = random(seed);
	author.together(() => {
		const book = new Writer(author);
		const chapters = Math.max(3, Math.round(words / 3300));
		const per = words / chapters;
		book.add('matter', null, 'Dedication', ['For the ones who wait up.'], { role: 'dedication' });
		book.add('chapter', null, '', prose(r, per * 0.4), { role: 'prologue' });
		let part: string | null = null;
		const partSize = Math.max(2, Math.ceil(chapters / 3));
		for (let c = 0; c < chapters; c++) {
			if (c % partSize === 0)
				part = book.add(
					'part',
					null,
					['The Harbor', 'The Long Winter', 'Salt'][c / partSize] ?? ''
				);
			const title = `${NAMES[c % NAMES.length]} and the ${WORDS[60 + (c % 30)]}`;
			// Now and then a chapter with no scenes in it.
			if (c % 7 === 3) {
				book.add('chapter', part, title, prose(r, per));
				continue;
			}
			const chapter = book.add('chapter', part, title);
			for (let s = 0; s < 4; s++) book.add('scene', chapter, s ? '' : 'Opening', prose(r, per / 4));
			if (c === 4) book.add('scene', chapter, 'A cut scene', prose(r, 120), { included: false });
		}
		book.add('chapter', null, 'Years later', prose(r, per * 0.3), { role: 'epilogue' });
		book.add('matter', null, 'Acknowledgments', prose(r, 60), { role: 'acknowledgments' });
	});
	author.leave();
	return hub;
}
