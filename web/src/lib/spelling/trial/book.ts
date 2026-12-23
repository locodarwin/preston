// A made-up book of a given length, with mistakes put into it.
import { Schema, type Node } from '@tiptap/pm/model';

export const schema = new Schema({
	nodes: {
		doc: { content: 'scene+' },
		scene: {
			content: 'block+',
			isolating: true,
			attrs: { height: { default: 0 } },
			toDOM: (node) => [
				'section',
				{ class: 'scene', style: `contain-intrinsic-height: auto ${node.attrs.height}px` },
				0
			]
		},
		paragraph: {
			group: 'block',
			content: 'inline*',
			parseDOM: [{ tag: 'p' }],
			toDOM: () => ['p', 0]
		},
		codeBlock: {
			group: 'block',
			content: 'text*',
			code: true,
			marks: '',
			parseDOM: [{ tag: 'pre' }],
			toDOM: () => ['pre', 0]
		},
		text: { group: 'inline' }
	},
	marks: {
		italic: { parseDOM: [{ tag: 'em' }], toDOM: () => ['em', 0] },
		code: { code: true, parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] }
	}
});

const COMMON =
	'the the the the and and of of to a a in was he she it that her his had with for on at as but from they were not said by be this which or have one all there when into out up then them would could been so if about down over back only like just through before after around where more no'.split(
		' '
	);
const RARE =
	'river lantern window harbor winter storm letter silver garden shadow kitchen morning bridge captain soldier whisper market mountain candle thunder ribbon copper engine village forest machine velvet sailor hammer mirror empire orchard station tunnel weather answer silence quarrel promise secret journey walked turned looked waited opened carried remembered followed crossed listened gathered burned folded reached watched climbed slowly gently bitter narrow hollow distant broken golden crooked careful sudden ancient quiet heavy pale restless'.split(
		' '
	);
const NAMES = ['Ysolde', 'Tomas', 'Kael’thorin', 'Mara', 'Elspeth'];
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

export function makeBook(words: number): Node {
	let seed = 12345;
	const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
	const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)];
	const word = () => {
		const chance = random();
		if (chance < 0.02) return pick(NAMES);
		if (chance < 0.6) return pick(COMMON);
		const right = pick(RARE);
		if (chance > 0.61) return right;
		// One word in a hundred has a letter wrong, each in its own way.
		const at = Math.floor(random() * right.length);
		return right.slice(0, at) + pick([...LETTERS]) + right.slice(at);
	};
	const sentence = () => {
		const said = Array.from({ length: 5 + Math.floor(random() * 16) }, word).join(' ');
		return said[0].toUpperCase() + said.slice(1) + pick(['.', '.', '.', '?']);
	};
	const scenes: Node[] = [];
	let total = 0;
	while (total < words) {
		const paragraphs: Node[] = [];
		let inScene = 0;
		while (inScene < Math.min(1500, words)) {
			const text = Array.from({ length: 1 + Math.floor(random() * 5) }, sentence).join(' ');
			inScene += text.split(' ').length;
			paragraphs.push(schema.nodes.paragraph.create(null, schema.text(text)));
		}
		total += inScene;
		const height = Math.round(inScene * 2.6);
		scenes.push(schema.nodes.scene.create({ height }, paragraphs));
	}
	return schema.nodes.doc.create(null, scenes);
}
