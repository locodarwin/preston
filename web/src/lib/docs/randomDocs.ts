// Documents of every kind of block the editor has, one inside another wherever it allows
// that, the same ones for the same number. Only tests and scripts import this.
import type { JSONContent } from '@tiptap/core';
import { needsMarkers } from './writeMarkdown';

export interface RandomDoc {
	seed: number;
	json: JSONContent;
}

/** Numbers from 0 to 1, the same ones for the same seed. */
function numbers(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), a | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** What Markdown could take for something else, or some readers for a letter and others not. */
const ODD =
	'😀 👩‍👩‍👧 שלום 1. 2) - * # > + | ` ~~ ** _ [x] [ ] <b> <br> &amp; \\ --- === ![ ]( http://a.b/c_d 1986. ``` $ ... " &nbsp; é \u200b = : <!--x--> &#35; ~~~ | - | a@b.cd ( ) -- “ ” ‘ ’ — … « » 。 \\|'.split(
		' '
	);

/** Names of things, which code, links and pictures are called: all that Markdown has a meaning for. */
const NAMES = [
	...['<details>', '> [!NOTE]', '- [ ] a', '- a', '1. a', '# a', '---', '```', '| a | b |', '`a`'],
	...['<!-- preston:table -->', '<!-- preston:columns -->', '<!-- preston:row -->', '-->', '<x>'],
	...[
		'[a](b)',
		'[]()',
		'![a](b)',
		'[a]',
		'a](b',
		'[',
		']',
		'!',
		'<b>a</b>',
		'<http://a.b>',
		'&lt;'
	],
	...[
		'&amp;',
		'&nbsp;',
		'&#35;',
		'a\\',
		'\\',
		'\\]',
		'\\`',
		'`',
		'``',
		'a`b',
		'*a*',
		'_',
		'~~a~~',
		'"a"'
	],
	...['http://a.b/c', 'a@b.cd', '(a)', ')', '(', 'a|b', '\\|', '$', '=', '😀', 'a  b']
];

const ADDRESSES = [
	...[
		'https://e.com/a',
		'/n/1',
		'https://e.com/a b',
		'https://e.com/(a)',
		'https://e.com/a)',
		'#x'
	],
	...['https://e.com/a?b=1&copy=2', 'https://e.com/a?b=1&amp;c=2', 'https://e.com/a&#35;b'],
	...['https://e.com/a\\b', 'https://e.com/a\\_b', 'https://e.com/a_b*c*', 'https://e.com/"q"'],
	...[
		'https://e.com/`a`',
		'https://e.com/a|b',
		'https://e.com/[a]',
		'https://e.com/%3Ca%3E',
		'mailto:a@b.cd'
	]
];

export function randomDoc(seed: number): RandomDoc {
	const next = numbers(seed);
	const chance = (percent: number) => next() * 100 < percent;
	const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)];
	const times = <T>(most: number, make: (i: number) => T) =>
		Array.from({ length: 1 + Math.floor(next() * most) }, (_, i) => make(i));
	let n = 0;
	const word = () => `w${n++}q`;
	const name = () => pick(['', word()]) + pick(NAMES) + pick(['', '', word(), ` ${word()}`]);

	const marks = (): JSONContent['marks'] => {
		if (chance(12)) return [{ type: 'code' }];
		const href = () => pick(ADDRESSES);
		const title = () => (chance(15) ? { title: name() } : {});
		return [
			...(chance(20) ? [{ type: 'link', attrs: { href: href(), ...title() } }] : []),
			...['bold', 'italic', 'bold', 'strike', 'underline']
				.filter((_, i, all) => all.indexOf(all[i]) === i && chance(35))
				.map((type) => ({ type })),
			...(chance(20) ? [{ type: 'highlight', attrs: { color: pick(['yellow', 'green']) } }] : []),
			...(chance(15) ? [{ type: 'textStyle', attrs: { font: null, size: 'large' } }] : [])
		];
	};
	const picture = (): JSONContent => ({
		type: 'image',
		attrs: {
			src: pick(['/files/a.png', '/a b.png']),
			alt: chance(50) ? name() : pick(['', 'pic']),
			title: null,
			size: pick([null, 50]),
			side: pick([null, 'left']),
			caption: chance(40) ? (chance(50) ? name() : word()) : null
		}
	});
	const words = (plain = false): JSONContent[] =>
		times(3, (i) => {
			if (!plain && chance(4)) return [{ type: 'text', text: ' ', marks: marks() }];
			let text = chance(20) ? pick(ODD) + pick(['', ' ']) : '';
			text += word();
			if (chance(15)) text += pick(['', ' ']) + pick(ODD);
			if (chance(5)) text = ' ' + text;
			if (chance(5)) text += `\n${word()}`;
			if (chance(i ? 40 : 60)) text += ' ';
			else if (chance(10)) text += '!';
			if (plain) return [{ type: 'text', text: text.replaceAll('\n', ' ') }];
			const marked = chance(35) ? marks() : [];
			// Code and links are often called what they are about.
			if (marked?.some((m) => m.type === 'code' || m.type === 'link') && chance(50)) text = name();
			const out: JSONContent[] = [
				{ type: 'text', text, ...(marked?.length ? { marks: marked } : {}) }
			];
			if (chance(12)) out.push({ type: 'hardBreak' });
			if (chance(6)) out.push(picture());
			if (chance(3)) out.push({ type: 'hardBreak' });
			return out;
		}).flat();
	const line = (empty = 12): JSONContent =>
		chance(empty)
			? { type: 'paragraph' }
			: { type: 'paragraph', content: chance(4) ? [picture()] : words() };
	const list = (deep: number): JSONContent => {
		const type = pick(['bulletList', 'orderedList', 'taskList']);
		const item = (): JSONContent => {
			const content = [line(30)];
			while (deep > 0 && content.length < 4 && chance(35)) content.push(block(deep - 1));
			return type === 'taskList'
				? { type: 'taskItem', attrs: { checked: chance(50) }, content }
				: { type: 'listItem', content };
		};
		const start = type === 'orderedList' && chance(30) ? pick([0, 2, 9, 1986]) : 1;
		return { type, ...(start === 1 ? {} : { attrs: { start } }), content: times(3, item) };
	};
	const blocks = (deep: number, most = 3) => times(most, () => block(deep));
	const table = (deep: number): JSONContent => {
		const cols = 1 + Math.floor(next() * 3);
		const [header, plain] = [chance(85), chance(50)];
		return {
			type: 'table',
			content: times(3, (r) => ({
				type: 'tableRow',
				content: Array.from({ length: cols }, () => ({
					type: header && !r ? 'tableHeader' : 'tableCell',
					...(chance(3) ? { attrs: { rowspan: 2 } } : {}),
					content: plain || chance(60) ? times(chance(20) ? 3 : 1, () => line()) : blocks(deep, 2)
				}))
			}))
		};
	};
	const code = (): JSONContent => ({
		type: 'codeBlock',
		attrs: { language: pick([null, 'js', 'mermaid']) },
		...(chance(10)
			? {}
			: {
					content: [
						{
							type: 'text',
							text: times(3, () => pick(['', '  ', '    ', '- ', '```', '> ', '\n']) + word()).join(
								'\n'
							)
						}
					]
				})
	});
	const block = (deep: number): JSONContent => {
		if (deep <= 0 || chance(38)) return line();
		const inside = deep - 1;
		return pick<() => JSONContent>([
			() => ({
				type: 'heading',
				attrs: { level: 1 + Math.floor(next() * 6) },
				content: words()
			}),
			() => list(inside),
			() => list(inside),
			() => list(inside),
			code,
			() => ({ type: 'blockquote', content: blocks(inside) }),
			() => ({
				type: 'callout',
				attrs: { kind: pick(['note', 'tip', 'warning']) },
				content: blocks(inside)
			}),
			() => ({ type: 'horizontalRule' }),
			() => ({
				type: 'drawingEmbed',
				attrs: {
					id: '7f3a91c2-6a0e-4d1b-9c55-2e8b7d10f4aa',
					name: chance(50) ? name() : `${word()} ${pick(ODD)}`.trim(),
					src: '/files/d.png',
					size: pick([null, 50])
				}
			}),
			() => {
				const count = pick([2, 2, 2, 3, 3, 4]);
				return {
					type: 'columns',
					attrs: { layout: count === 3 ? '1:1:1' : count === 4 ? '1:1' : pick(['1:1', '2:1']) },
					content: Array.from({ length: count }, () => ({
						type: 'column',
						content: blocks(inside, 2)
					}))
				};
			},
			() => ({
				type: 'fold',
				attrs: { open: chance(50) },
				content: [
					{ type: 'foldTitle', ...(chance(20) ? {} : { content: words(true) }) },
					...blocks(inside, 2)
				]
			}),
			() => table(inside)
		])();
	};
	const json = { type: 'doc', content: blocks(4, 4) };
	return { seed, json: JSON.parse(JSON.stringify(json)) };
}

/** Every word in a document, in the order they stand. */
export function wordsIn(doc: JSONContent): string[] {
	const said = (n: JSONContent): string =>
		n.text ??
		` ${n.attrs?.alt ?? ''} ${n.attrs?.caption ?? ''} ${n.attrs?.name ?? ''} ${(n.content ?? []).map(said).join('')} `;
	return said(doc).match(/w\d+q/g) ?? [];
}

/**
 * A document as Markdown can hold it, which is all that may differ in one that was written
 * and read again. This is the whole list of what is lost, and no words are in it:
 *
 * - an empty line at the very end, and line breaks and spaces at the end of a line;
 * - bold and other marks on spaces alone;
 * - a line break in a heading or a fold's title, which becomes a space;
 * - a table's first row as an ordinary one: it is the header, unless the table is written
 *   with markers;
 * - a new line in inline code, which becomes a space;
 * - an address written out that is no link: the app's reader makes it one;
 * - in a table without markers, the difference between a line break and a new line in text.
 */
export function asMarkdownHolds(doc: JSONContent): JSONContent {
	const content = (doc.content ?? []).map((n) => held(n));
	while (content.at(-1)?.type === 'paragraph' && !content.at(-1)!.content?.length) content.pop();
	return { ...doc, content };
}

function held(n: JSONContent, inLine = false): JSONContent {
	if (n.type === 'paragraph' || n.type === 'heading')
		return { ...n, content: heldLine(n.content ?? [], n.type === 'heading' ? ' ' : inLine) };
	if (n.type !== 'table' || needsMarkers(n))
		return n.content ? { ...n, content: n.content.map((c) => held(c)) } : n;
	return {
		...n,
		content: (n.content ?? []).map((row, r) => ({
			...row,
			content: (row.content ?? []).map((cell) => ({
				...cell,
				type: r ? 'tableCell' : 'tableHeader',
				content: cell.content?.map((c) => held(c, true))
			}))
		}))
	};
}

/** breaks: true makes every new line a line break, and a string takes the place of them all. */
function heldLine(given: JSONContent[], breaks: boolean | string): JSONContent[] {
	const out = given.flatMap((n): JSONContent[] => {
		if (n.type === 'hardBreak')
			return typeof breaks === 'string' ? [{ type: 'text', text: breaks }] : [n];
		if (n.type !== 'text') return [n];
		const isAddress = (m: NonNullable<JSONContent['marks']>[number]) =>
			m.type === 'link' && String(m.attrs?.href).replace(/^mailto:/, '') === n.text;
		if (n.marks?.some(isAddress)) n = { ...n, marks: n.marks.filter((m) => !isAddress(m)) };
		if (n.marks?.some((m) => m.type === 'code'))
			return [{ ...n, text: n.text!.replaceAll('\n', ' ') }];
		const text = typeof breaks === 'string' ? n.text!.replaceAll('\n', breaks) : n.text!;
		return text.split(/([ \t]+|\n)/).flatMap((part): JSONContent[] => {
			if (!part) return [];
			if (part === '\n' && breaks === true) return [{ type: 'hardBreak' }];
			if (/\S/.test(part)) return [{ ...n, text: part }];
			return [{ type: 'text', text: part }];
		});
	});
	const isSpace = (n?: JSONContent) =>
		n?.type === 'text' && /^[ \t]+$/.test(n.text!) && !n.marks?.some((m) => m.type === 'code');
	while (out.length && (out.at(-1)!.type === 'hardBreak' || isSpace(out.at(-1)))) out.pop();
	return out;
}
