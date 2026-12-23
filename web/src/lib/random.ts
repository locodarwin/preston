// Chance that comes out the same each time, for the tests: numbers, sentences and
// documents of them. The same seed always gives the same.
import * as Y from 'yjs';
import { FRAGMENT } from './sync/liveBody';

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
const NAMES = ['Maren', 'Tobias', 'Ilse', 'Corvin', 'Hanne', 'Oskar'];

function sentence(r: () => number): string {
	const n = 5 + Math.floor(r() * 16);
	const words: string[] = [];
	for (let i = 0; i < n; i++)
		words.push(
			r() < 0.045 ? NAMES[Math.floor(r() * NAMES.length)] : WORDS[Math.floor(r() * WORDS.length)]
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

/** Writes paragraphs at the end of a page's document. *Words* between asterisks are italic. */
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
