// Long random runs of two people writing in one note with everyday words: the same few
// come again and again, with spaces between them and emoji among them, so that what undo
// takes for the same letters has to be the same. In undoRuns.ts every letter is typed once,
// which finds one that is lost and never one that is mistaken for another. A run is its
// seed. Only tests import it.
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import * as Y from 'yjs';
import { headless, type Headless } from './headless';
import { Broken, dice, type Dice } from './undoRuns';

const WORDS = 'the a sea tide was and the of boat low she said café 😀 👩‍👧 🌊🌊'.split(' ');
export const phrase = (pick: (from: readonly string[]) => string, n: number): string =>
	Array.from({ length: n }, () => pick(WORDS)).join(' ');
/** The line between the two halves of a note, which nobody touches. */
export const MARK = '=====';
/** Half of an emoji, or what is written where one was cut. */
const BROKEN = /\ufffd|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Some blocks, short enough to read in what is told of a run that fails. */
export function short(blocks: Fragment): string {
	let out = '';
	blocks.forEach((node) => {
		// Bold on a line break or a picture is left out: the live document has no place for it.
		const marks = node.isText ? node.marks.map((m) => m.type.name[0]).join('') : '';
		const said = node.isText ? node.text : `${node.type.name}(${short(node.content)})`;
		out += marks ? `<${marks}>${said}</>` : said;
	});
	return out;
}

/** A place in some text that is in no emoji; or, for whole words, at the start of one. */
export function placeIn(text: string, at: number, isWhole: boolean): number {
	const isBad = () =>
		isWhole
			? text[at - 1] !== ' '
			: /[\udc00-\udfff\u200d]/.test(text[at] ?? '') || text[at - 1] === '\u200d';
	while (at > 0 && isBad()) at--;
	return at;
}

const lettersOf = (text: string) => [...text.replace(/\s/g, '')];
/** Those of the first that the second has not as many of. */
function more(a: string[], b: string[]): string[] {
	const left = new Map<string, number>();
	for (const x of b) left.set(x, (left.get(x) ?? 0) + 1);
	return a.filter((x) => {
		const n = left.get(x) ?? 0;
		left.set(x, n - 1);
		return n <= 0;
	});
}
/** As many of each letter as either has. */
const most = (a: string[], b: string[]) => [...a, ...more(b, a)];
/** What a step put in and took out, and may have left as it was: all between the first change and the last. */
export interface Between {
	in: string[];
	out: string[];
}
export function between(was: string, is: string, did: string): Between {
	// By words: "tide" typed over by "and she" would leave its last letter as it was.
	const [a, b] = [was.split(' '), is.split(' ')];
	let [i, j] = [0, 0];
	while (i < a.length && a[i] === b[i]) i++;
	while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
	const some = (words: string[]) => lettersOf(words.slice(i, words.length - j).join(''));
	// "Tide" typed over by "low tide" is another "tide" now, though it reads as if it stayed.
	const [, by = '', over = ''] = /^types "(.*)" over (.*) in /.exec(did) ?? [];
	return { in: most(some(b), lettersOf(by)), out: most(some(a), lettersOf(over)) };
}
/** Whether undo or redo took, or brought, more of any letter than its step had; what is wrong, or null. */
export function tooMuch(steps: Between[], way: 'undo' | 'redo', was: string, is: string) {
	const [a, b] = [lettersOf(was), lettersOf(is)];
	const [came, went] = way === 'undo' ? (['out', 'in'] as const) : (['in', 'out'] as const);
	const lost = more(
		more(a, b),
		steps.flatMap((s) => s[went])
	);
	const come = more(
		more(b, a),
		steps.flatMap((s) => s[came])
	);
	if (lost.length) return `${way} took ${lost.join('')} too`;
	return come.length ? `${way} brought ${come.join('')} too` : null;
}
export const isBroken = (text: string) => BROKEN.test(text);

interface Line {
	pos: number;
	node: PMNode;
}
/** The blocks of somebody's half, or of the whole note. */
function half(h: Headless, who: number | null): { from: number; to: number } {
	const { doc } = h.editor.state;
	if (who === null) return { from: 0, to: doc.content.size };
	let [end, start] = [-1, -1];
	doc.forEach((node, pos) => {
		if (node.textContent === MARK) [end, start] = [pos, pos + node.nodeSize];
	});
	if (end < 0) throw new Error('the line between them is gone');
	return who === 0 ? { from: 0, to: end } : { from: start, to: doc.content.size };
}
const said = (h: Headless, who: number | null) => {
	const { from, to } = half(h, who);
	return short(h.editor.state.doc.slice(from, to).content);
};
function linesIn(h: Headless, who: number | null): Line[] {
	const { from, to } = half(h, who);
	const out: Line[] = [];
	h.editor.state.doc.descendants((node, pos) => {
		if (node.isTextblock && pos >= from && pos < to) out.push({ pos: pos + 1, node });
		return !node.isTextblock;
	});
	return out;
}

/** One thing somebody does in their lines. Says what, for the story of a run that fails. */
function act(h: Headless, d: Dice, all: Line[], clip: { is: Slice | null }, isWhole: boolean) {
	const { editor } = h;
	const { state } = editor;
	const line = d.pick(all);
	const i = all.indexOf(line);
	const { size } = line.node.content;
	const text = line.node.textBetween(0, size, '', '\ufffc');
	const x = placeIn(text, d.upTo(size + 1), isWhole);
	const far = x + (isWhole ? 4 : 1) + d.upTo(d.chance(20) ? 40 : 8);
	const y = placeIn(text, Math.min(size, far), isWhole);
	const put = (from: number, to = from) => {
		const at = TextSelection.create(editor.state.doc, line.pos + from, line.pos + to);
		editor.view.dispatch(editor.state.tr.setSelection(at));
	};
	const words = (n: number) => phrase(d.pick, 1 + d.upTo(n));
	const what = d.upTo(100);
	if (what < 28) {
		put(x);
		const said = words(4) + (isWhole || d.chance(50) ? ' ' : '');
		h.type(said);
		return `types "${said}" at ${i}:${x}`;
	}
	if (what < 38) {
		const there = [...text.matchAll(/[^\s\ufffc]+/g)];
		if (!there.length) return 'nothing';
		const word = d.pick(there);
		put(word.index, word.index + word[0].length);
		const by = words(2);
		h.type(by);
		return `types "${by}" over ${word[0]} in ${i}`;
	}
	if (what < 47) {
		if (y <= x) return 'nothing';
		put(x, y);
		editor.commands.deleteSelection();
		return `deletes ${i}:${x}-${y}`;
	}
	if (what < 55) {
		put(x);
		return `Enter ${i}:${x} ${h.press('Enter')}`;
	}
	if (what < 61) {
		if (!i) return 'nothing';
		put(0);
		return `joins ${i} ${h.press('Backspace')}`;
	}
	if (what < 69) {
		if (y <= x) return 'nothing';
		put(x, y);
		const mark = d.pick(['bold', 'italic', 'underline', 'highlight']);
		editor.commands.toggleMark(mark);
		return `${mark} ${i}:${x}-${y}`;
	}
	put(x);
	if (what < 73) return `heading ${i} ${editor.commands.toggleHeading({ level: 2 })}`;
	if (what < 79) {
		const name = d.pick([
			'toggleBulletList',
			'toggleOrderedList',
			'toggleTaskList',
			'toggleBlockquote'
		] as const);
		return `${name} ${i} ${editor.commands[name]()}`;
	}
	if (what < 82) {
		const key = d.pick(['Tab', 'Shift-Tab']);
		return `${key} ${i} ${h.press(key)}`;
	}
	if (what < 84) return `breaks ${i}:${x} ${editor.commands.setHardBreak()}`;
	if (what < 86) {
		if (line.node.type.spec.code) return 'nothing';
		const image = state.schema.nodes.image.create({ src: `/api/v1/files/${d.upTo(9)}` });
		editor.view.dispatch(state.tr.insert(line.pos + x, image));
		return `picture ${i}:${x}`;
	}
	if (what < 91) {
		if (y <= x) return 'nothing';
		clip.is = state.doc.slice(line.pos + x, line.pos + y);
		if (d.chance(40)) return `copies ${i}:${x}-${y}`;
		put(x, y);
		editor.commands.deleteSelection();
		return `cuts ${i}:${x}-${y}`;
	}
	if (what < 97) {
		if (!clip.is) return 'nothing';
		editor.view.dispatch(editor.state.tr.replaceSelection(clip.is));
		return `pastes ${i}:${x}`;
	}
	if (what < 98) return `table ${editor.commands.insertTable({ rows: 2, cols: 2 })}`;
	const { paragraph } = state.schema.nodes;
	const lines = [3, 2].map((n) => paragraph.create(null, state.schema.text(`${words(n)} `)));
	editor.view.dispatch(editor.state.tr.replaceSelection(new Slice(Fragment.from(lines), 1, 1)));
	return `pastes lines ${i}:${x}`;
}

interface Options {
	steps?: number;
	/** They hear of each other now and then, and not at once. */
	late?: boolean;
	without?: ReadonlySet<number>;
}
/** Two people in one note of six lines, with a line between the first three and the last. */
function open(seed: number, late: boolean) {
	const d = dice(seed);
	const story: string[] = [];
	const waiting: Uint8Array[][] = [[], []];
	const docs = [0, 1].map((i) => {
		const doc = new Y.Doc();
		doc.clientID = 1 + i * 1000 + d.upTo(1000);
		return doc;
	});
	const people = docs.map((doc) => headless(doc));
	docs.forEach((doc, i) =>
		doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin === 'heard') return;
			if (late) waiting[1 - i].push(u);
			else Y.applyUpdate(docs[1 - i], u, 'heard');
		})
	);
	const isWaiting = () => waiting.some((w) => w.length);
	const hear = () => {
		// An editor may tidy up what it hears, and the other hears of that.
		for (let n = 0; n < 6 && isWaiting(); n++)
			for (const i of [0, 1])
				for (const u of waiting[i].splice(0)) Y.applyUpdate(docs[i], u, 'heard');
	};
	const lines = () =>
		Array.from({ length: 3 }, () => ({
			type: 'paragraph',
			content: [{ type: 'text', text: `${phrase(d.pick, 4 + d.upTo(6))} ` }]
		}));
	const mark = { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: MARK }] };
	people[0].editor.commands.setContent({
		type: 'doc',
		content: [...lines(), mark, ...lines(), { type: 'paragraph' }]
	});
	hear();
	for (const h of people) h.undo.clear();
	const broken = (what: string) => new Broken(seed, story, what);
	const same = () => {
		if (isWaiting()) return;
		const [a, b] = people.map((h) => said(h, null));
		if (a !== b) throw broken(`they see two notes:\n${a}\n${b}`);
		if (isBroken(a)) throw broken(`an emoji is broken:\n${a}`);
	};
	return { people, story, hear, broken, same };
}

/**
 * Each keeps to their own half, so nobody ever changes the lines the other's steps are in:
 * every one of those must give the half back exactly, none may be passed over, and the
 * other half stays as it is.
 */
export function halves(
	seed: number,
	{ steps = 40, late = false, without = new Set() }: Options = {}
): number {
	const { people, story, hear, broken, same } = open(seed, late);
	/** Each one's half, at each length of the list of steps they can undo. */
	const was = people.map((h, i) => [said(h, i)]);
	const clips = people.map(() => ({ is: null as Slice | null }));
	const back = (who: number, way: 'undo' | 'redo', how = way as string) => {
		const h = people[who];
		const { undoStack, redoStack } = h.undo;
		const [from, to] = way === 'undo' ? [undoStack, redoStack] : [redoStack, undoStack];
		const [n, m, here] = [from.length, to.length, undoStack.length];
		const [now, other] = [said(h, who), said(h, 1 - who)];
		story.push(`${who} ${how}`);
		h.press(way === 'undo' ? 'Mod-z' : 'Mod-y');
		const is = said(h, who);
		// One that changes nothing is passed over, and is gone from the list.
		const passed = n - from.length - (to.length - m);
		const gone = was[who].splice(way === 'undo' ? here - passed : here + 1, passed);
		if (gone.some((x) => x !== undefined && x !== now))
			throw broken(`a step was passed over:\n${gone.join('\n')}\nwas ${now}\nis  ${is}`);
		const want = was[who][undoStack.length];
		if (want !== undefined && is !== want)
			throw broken(`${way}, it is not as it was:\nwant ${want}\nis   ${is}`);
		if (said(h, 1 - who) !== other)
			throw broken(`${way} changed the other half:\nwas ${other}\nis  ${said(h, 1 - who)}`);
		same();
	};
	for (let k = 0; k < steps; k++) {
		// Each from dice of its own, so that leaving one out leaves the others as they are.
		const d = dice(seed * 1000 + k);
		if (without.has(k)) continue;
		if (late && d.chance(25)) {
			hear();
			story.push('they hear');
		}
		const who = d.upTo(2);
		const h = people[who];
		const { undoStack } = h.undo;
		const what = d.upTo(100);
		if (what < 14 && undoStack.length) back(who, 'undo');
		else if (what < 22 && h.undo.redoStack.length) back(who, 'redo');
		else {
			h.undo.stopCapturing();
			const before = undoStack.length;
			story.push(`${who} ${act(h, d, linesIn(h, who), clips[who], false)}`);
			same();
			// Nothing came of it. The list is a new one when something did.
			if (h.undo.redoStack.length) continue;
			// A key can be two steps, as "- " is: typed, and made a list.
			for (let j = before + 1; j < undoStack.length; j++) delete was[who][j];
			was[who].length = undoStack.length + 1;
			was[who][undoStack.length] = said(h, who);
		}
	}
	for (const way of ['redo', 'undo', 'redo', 'undo'] as const)
		for (const who of [0, 1])
			while (people[who].undo[`${way}Stack`].length) back(who, way, `${way}, all of them`);
	hear();
	same();
	for (const h of people) h.close();
	return story.length;
}

/**
 * Both write anywhere, by whole words. What undo may take and bring back is told by how
 * many there are of each letter, which is less than undoRuns.ts asks, of words that are
 * alike.
 */
export function mixed(seed: number, { steps = 40, without = new Set() }: Options = {}): number {
	const { people, story, broken, same } = open(seed, false);
	const text = () => people[0].editor.state.doc.textContent;
	const mine: { undo: Between[]; redo: Between[] }[] = [
		{ undo: [], redo: [] },
		{ undo: [], redo: [] }
	];
	const clips = people.map(() => ({ is: null as Slice | null }));
	const back = (who: number, way: 'undo' | 'redo') => {
		const h = people[who];
		const other = way === 'undo' ? 'redo' : 'undo';
		const was = text();
		// The editor tidies up after what it hears, now and then in a step of its own.
		const [from, to] = [mine[who][way], mine[who][other]];
		while (from.length < h.undo[`${way}Stack`].length) from.push({ in: [], out: [] });
		story.push(`${who} ${way}`);
		h.press(way === 'undo' ? 'Mod-z' : 'Mod-y');
		same();
		const taken = from.splice(h.undo[`${way}Stack`].length);
		const wrong = tooMuch(taken, way, was, text());
		if (wrong) throw broken(`${wrong}:\n${was}\n${text()}`);
		const all = { in: taken.flatMap((s) => s.in), out: taken.flatMap((s) => s.out) };
		while (to.length < h.undo[`${other}Stack`].length) to.push(all);
	};
	for (let k = 0; k < steps; k++) {
		const d = dice(seed * 1000 + k);
		if (without.has(k)) continue;
		const who = d.upTo(2);
		const h = people[who];
		const what = d.upTo(100);
		if (what < 18 && h.undo.undoStack.length) back(who, 'undo');
		else if (what < 28 && h.undo.redoStack.length) back(who, 'redo');
		else {
			h.undo.stopCapturing();
			const was = text();
			const what = act(h, d, linesIn(h, null), clips[who], true);
			story.push(`${who} ${what}`);
			same();
			if (h.undo.redoStack.length) continue;
			mine[who].redo = [];
			const did = between(was, text(), what);
			const { undo } = mine[who];
			while (undo.length < h.undo.undoStack.length) undo.push(did);
		}
	}
	for (const way of ['undo', 'redo', 'undo', 'redo'] as const)
		for (const who of [0, 1]) while (people[who].undo[`${way}Stack`].length) back(who, way);
	for (const h of people) h.close();
	return story.length;
}
