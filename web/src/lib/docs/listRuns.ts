// Two people who write in lines and lists at random, put line breaks and pictures in
// them, and press Backspace and Delete at their edges: at the same moment, each hearing
// of the other late, or one in the Markdown view. Nothing here takes words out, so every
// word is there at the end, once, or the person who wrote it is told. Drawn from a seed,
// so a run that goes wrong goes wrong the same way each time. Only tests import it.
import type { Editor, JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';

/** One of the two. */
export interface Writing {
	editor: Editor;
	/** unsaid: as a phone's keyboard has it, which changes the text and says nothing of the key. */
	press(key: string, unsaid?: boolean): boolean;
	/** What comes next is a step of undo of its own. */
	boundary(): void;
	undo(): void;
	redo(): void;
	/** Words that had no place to go, which the person is told of. */
	lost(): string;
}
export interface Both {
	sides: [Writing, Writing];
	/**
	 * The first has the text as Markdown, and changes it so while the other does something.
	 * reads is whether that is read as the lines it is of: a line break with nothing after
	 * it is not, nor a divider right below words in a list.
	 */
	markdown(change: (md: string, reads: boolean) => string, meanwhile: () => void): void;
	/**
	 * The one thing allowed for: the letters of lines in which two people began at once, each
	 * with a text of their own, of which the editor makes one by copying. They can be there
	 * twice, or in another order. None may be gone, and no other letter is let off.
	 */
	loose(): ReadonlySet<string>;
	/**
	 * Whether each line, in order, has no text of its own, not even an empty one. Words typed
	 * in a line that was emptied leave the note when the other puts a line break or a picture
	 * in it at that moment: the person is told, and that is known (liveText.spec.ts).
	 */
	untouched(): boolean[];
	/** Off, each writes without hearing of the other; on, all of it comes together. */
	online(on: boolean): void;
	/** How the two differ, or one from its live documents; null when they don't. */
	differ(): string | null;
	close(): void;
}

type Random = () => number;
const LISTS = ['toggleBulletList', 'toggleOrderedList', 'toggleTaskList'] as const;
const isList = (n: Node | null) => !!n && /List$/.test(n.type.name);

const afterList = (doc: Node, line: number) => isList(doc.resolve(line - 1).nodeBefore);

/** The lines there are: where each begins and ends. */
function linesOf(doc: Node) {
	const out: { from: number; to: number }[] = [];
	doc.descendants((n, pos) => {
		if (n.isTextblock) out.push({ from: pos + 1, to: pos + 1 + n.content.size });
		return !n.isTextblock;
	});
	return out;
}
const characters = new Intl.Segmenter('en', { granularity: 'grapheme' });
/** The places a cursor can be in a line: never inside an emoji. */
export function placesIn(doc: Node, { from, to }: { from: number; to: number }): number[] {
	const text = doc.textBetween(from, to, undefined, '\ufffc');
	return [...characters.segment(text)].map((c) => from + c.index).concat(to);
}
/** What a line can hold besides words. */
export const ATOMS: JSONContent[] = [
	{ type: 'hardBreak' },
	{ type: 'image', attrs: { src: '/pictures/x.png' } }
];
/** What the editor is sent first has it take the cursor from the page, where it is elsewhere by now. */
export function unsaid(editor: Editor, press: () => boolean): boolean {
	const moves = ({ transaction: tr }: { transaction: Transaction }) => {
		editor.off('transaction', moves);
		if (tr.docChanged) return;
		const { doc, selection } = editor.state;
		const before = TextSelection.near(doc.resolve(Math.max(0, selection.$from.before() - 1)), -1);
		editor.view.dispatch(editor.state.tr.setSelection(before));
	};
	editor.on('transaction', moves);
	try {
		return press();
	} finally {
		editor.off('transaction', moves);
	}
}
/** Letters that are typed once each. */
export const unique = (text: string) => text.replace(/[^\u4e00-\u9fff]/g, '');
const lettersOf = (w: Writing) => unique(w.editor.state.doc.textContent);
/** Words typed again and again, which look the same wherever they are. */
export const AGAIN = [
	' ',
	' a',
	'aa',
	' the tide',
	' the tide ',
	'\u{1f30a}',
	'\u{1f332}\u{1f30a}',
	' \u{1f469}\u200d\u{1f680}'
];
/** How often each letter is there, apart from those typed once and from spaces. */
function counted(text: string) {
	const out = new Map<string, number>();
	for (const c of text) if (!/[\u4e00-\u9fff\s]/.test(c)) out.set(c, (out.get(c) ?? 0) + 1);
	return out;
}
/** The text as it is shown, to be compared and to be read when a run goes wrong. */
const shown = (w: Writing) => w.editor.state.doc.toString();

/** What went wrong, or nothing. With one of them writing alone, each key is undone and done again. */
export function listRun(both: Both, r: Random, alone: boolean, rounds = 12): string {
	const { sides } = both;
	const story: string[] = [];
	const wrong = (what: string) =>
		`${what}\n${story.slice(-12).join('\n')}\n${shown(sides[0])}\n${shown(sides[1])}`;
	const pick = <T>(from: readonly T[]): T => from[Math.floor(r() * from.length)];
	let next = 0x4e00;
	const typed = new Set<string>(lettersOf(sides[0]));
	/** Words that are there more than once, as they were typed. */
	const again = counted(sides[0].editor.state.doc.textContent);
	/** Letters whose order and number are held to. */
	const held = (text: string) => [...text].filter((c) => !both.loose().has(c)).join('');
	const put = (w: Writing, pos: number) =>
		w.editor.view.dispatch(
			w.editor.state.tr.setSelection(TextSelection.create(w.editor.state.doc, pos))
		);
	/** Types where it is told to: letters that come once each, and now and then words that don't. */
	const type = (w: Writing, pos: number, n = 1 + Math.floor(r() * 3)) => {
		let text = '';
		for (; n > 0; n--) text += String.fromCharCode(next++);
		for (const c of text) typed.add(c);
		put(w, pos);
		const more = r() < 0.4 ? pick(AGAIN) : '';
		for (const [c, n] of counted(more)) again.set(c, (again.get(c) ?? 0) + n);
		for (const c of text + more) w.editor.view.dispatch(w.editor.state.tr.insertText(c));
		story.push(`${sides.indexOf(w)} types ${text}${more}`);
		return text;
	};
	/** An edge of a line, by a list where there is one: which key, and where. */
	const edge = (w: Writing) => {
		const { doc } = w.editor.state;
		const lines = linesOf(doc);
		const all = lines.flatMap(({ from, to }) => [
			{ key: 'Backspace', pos: from, by: afterList(doc, from) },
			{ key: 'Delete', pos: to, by: isList(doc.resolve(to + 1).nodeAfter) }
		]);
		const near = all.filter((x) => x.by);
		return near.length && r() < 0.75 ? pick(near) : pick(all);
	};
	const structure = (w: Writing) => {
		const line = pick(linesOf(w.editor.state.doc));
		put(w, pick(placesIn(w.editor.state.doc, line)));
		const what = r();
		if (what < 0.4) return `Enter ${w.press('Enter')}`;
		if (what < 0.7) {
			const name = pick(LISTS);
			return `${name} ${w.editor.commands[name]()}`;
		}
		if (what < 0.78) {
			const at = pick(linesOf(w.editor.state.doc).filter((l) => r() < 0.3 || l.from === l.to));
			if (at) put(w, at.from);
			const atom = pick(ATOMS);
			return `${atom.type} ${w.editor.commands.insertContent(atom)}`;
		}
		if (what < 0.94) {
			const key = pick(['Tab', 'Tab', 'Shift-Tab']);
			return `${key} ${w.press(key)}`;
		}
		put(w, line.to);
		const content: JSONContent = pick([
			{ type: 'horizontalRule' },
			{ type: 'blockquote', content: [{ type: 'paragraph' }] }
		]);
		return `${content.type} ${w.editor.commands.insertContent(content)}`;
	};
	const all = () => {
		const bad = both.differ();
		if (bad) return bad;
		const all = sides[0].editor.state.doc.textContent;
		const text = unique(all);
		const once = held(text);
		if (new Set(once).size !== once.length) return `a letter is there twice: ${once}`;
		const gone = [...typed].filter((c) => !text.includes(c));
		if (gone.length) return `gone: ${gone.join('')}`;
		// Half an emoji is none.
		if (!all.isWellFormed() || all.includes('\ufffd')) return 'an emoji is broken';
		const now = counted(all);
		for (const [c, n] of again) {
			const there = now.get(c) ?? 0;
			if (there < n || (there > n && !both.loose().size)) return `${there} of ${c}, not ${n}`;
		}
		return null;
	};
	/**
	 * Which of some letters are gone. Words written in a line that was put in another
	 * meanwhile have lost their place, as anywhere else, and the person who wrote them is told.
	 */
	const lostOf = (late: string): string | { wrong: string } => {
		const lost = [...late].filter((c) => !lettersOf(sides[0]).includes(c)).join('');
		for (const c of lost) typed.delete(c);
		const said = sides.map((s) => s.lost()).join('');
		// What else was typed there went with them, and was told too.
		if (lost)
			for (const [c, n] of again) {
				const now = counted(sides[0].editor.state.doc.textContent).get(c) ?? 0;
				again.set(c, Math.max(now, n - (counted(said).get(c) ?? 0)));
			}
		return [...lost].some((c) => !said.includes(c))
			? { wrong: `lost without a word: ${lost}` }
			: lost;
	};
	for (let round = 0; round < rounds; round++) {
		// At the same moment, each hearing of the other at once.
		for (let i = 0; i < 8; i++) {
			const w = alone ? sides[0] : pick(sides);
			const what = r();
			w.boundary();
			if (what < 0.35) {
				const line = pick(linesOf(w.editor.state.doc));
				type(w, pick(placesIn(w.editor.state.doc, line)));
			} else if (what < 0.65) {
				const did = structure(w);
				story.push(`${sides.indexOf(w)} ${did}`);
			} else {
				const { key, pos } = edge(w);
				put(w, pos);
				const [before, was] = [lettersOf(w), shown(w)];
				w.press(key);
				story.push(`${sides.indexOf(w)} ${key}`);
				// Lines join those they stand next to: no word goes past another.
				if (held(lettersOf(w)) !== held(before)) return wrong(`${key} moved words: ${before}`);
				const now = shown(w);
				if (alone && now !== was) {
					w.undo();
					if (shown(w) !== was) return wrong(`${key} undone is not as it was: ${was}`);
					// The same key from a keyboard that does not say it is one.
					if (key === 'Backspace' && afterList(w.editor.state.doc, pos)) {
						put(w, pos);
						w.press(key, true);
						if (shown(w) !== now) return wrong(`${key}, unsaid, does otherwise than: ${now}`);
						w.undo();
						if (shown(w) !== was) return wrong(`${key}, unsaid, undone is not: ${was}`);
						put(w, pos);
						w.press(key);
						w.undo();
					}
					w.redo();
					if (shown(w) !== now) return wrong(`${key} done again is not as it was: ${now}`);
				}
			}
			const bad = all();
			if (bad) return wrong(bad);
		}
		if (alone) continue;
		// Each hears of the other late, and both write in the same few lines, empty ones too.
		both.online(false);
		const lines = linesOf(sides[0].editor.state.doc);
		const empty = lines.filter((l) => l.from === l.to);
		const same = [pick(lines), empty.length ? pick(empty) : pick(lines)];
		const said: string[] = [];
		for (const [i, w] of sides.entries()) {
			const at = pick(same);
			said[i] = type(w, i ? at.from : at.to, 3);
		}
		both.online(true);
		const bad = all();
		if (bad) return wrong(`both wrote in a line: ${bad}`);
		const text = lettersOf(sides[0]);
		for (const words of said)
			if ([...held(text)].filter((c) => words.includes(c)).join('') !== held(words))
				return wrong(`not in the order they were typed: ${words}`);
		// One writes in an empty line, and the other puts a line break or a picture in it.
		const now = linesOf(sides[0].editor.state.doc);
		const blank = now.find((l) => l.from === l.to);
		if (blank) {
			both.online(false);
			const untouched = both.untouched()[now.indexOf(blank)];
			const [writes, puts] = r() < 0.5 ? sides : [sides[1], sides[0]];
			put(puts, blank.from);
			const atom = pick(ATOMS);
			puts.editor.commands.insertContent(atom);
			const late = type(writes, blank.from, 3);
			story.push(`meanwhile ${sides.indexOf(puts)} ${atom.type}`);
			both.online(true);
			const lost = untouched ? '' : lostOf(late);
			if (typeof lost !== 'string') return wrong(lost.wrong);
			const bad = all();
			if (bad) return wrong(`one put a ${atom.type} in an empty line, the other wrote: ${bad}`);
		}
		// One writes in the Markdown view, and the other in the note.
		{
			const line = pick(linesOf(sides[1].editor.state.doc).filter((l) => l.from < l.to));
			const after = sides[1].editor.state.doc.resolve(line.to).nodeBefore?.text;
			const words = String.fromCharCode(next++, next++);
			let late = '';
			let same = false;
			both.markdown(
				(md, reads) => {
					for (const c of words) typed.add(c);
					same = reads;
					const lines = md.split('\n');
					// One place, or two with others between: paragraphs of their own, or the end of
					// a line that has words.
					for (const word of r() < 0.5 ? [words] : words) {
						const ends = lines.flatMap((l, i) => (/[\u4e00-\u9fff]$/.test(l) ? [i] : []));
						const gaps = lines.flatMap((l, i) => (l ? [] : [i]));
						if (gaps.length && r() < 0.6) lines.splice(pick(gaps), 0, '', word);
						else if (ends.length) lines[pick(ends)] += ` ${word}`;
						else lines.push('', word);
					}
					return lines.join('\n');
				},
				() => (late = type(sides[1], line.to, 3))
			);
			story.push(`meanwhile 0 in Markdown ${words}`);
			const lost = lostOf(late);
			if (typeof lost !== 'string') return wrong(lost.wrong);
			const bad = all();
			if (bad) return wrong(`one wrote in Markdown, the other in the note: ${bad}`);
			const text = shown(sides[0]);
			const at = text.indexOf(late);
			const before = text.slice(0, at).replace(new RegExp(` [${words}]+`, 'g'), '');
			if (
				same &&
				after &&
				/\S/.test(after) &&
				!lost &&
				held(late) === late &&
				!before.endsWith(after)
			)
				return wrong(`typed after ${after}, and now elsewhere: ${late}`);
		}
		// One joins lines while the other writes, in those or elsewhere.
		both.online(false);
		const { key, pos } = edge(sides[0]);
		put(sides[0], pos);
		sides[0].press(key);
		const line = r() < 0.5 ? pick(lines) : pick(linesOf(sides[1].editor.state.doc));
		const size = sides[1].editor.state.doc.content.size;
		const { $head } = TextSelection.near(
			sides[1].editor.state.doc.resolve(Math.min(line.to, size)),
			-1
		);
		const places = placesIn(sides[1].editor.state.doc, { from: $head.start(), to: $head.end() });
		const late = type(
			sides[1],
			places.findLast((x) => x <= $head.pos)!,
			3
		);
		story.push(`meanwhile 0 ${key}`);
		both.online(true);
		const lost = lostOf(late);
		if (typeof lost !== 'string') return wrong(lost.wrong);
		const after = all();
		if (after) return wrong(`one joined lines, the other wrote: ${after}`);
	}
	return '';
}
