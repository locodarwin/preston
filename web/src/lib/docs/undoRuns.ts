// Long random runs of writing in a note, for undo's sake: typing, deleting, formatting,
// lists, tables and pasting, undone and done again, alone or with somebody else
// writing in the same note. A run is its seed: the same seed is the same run. Only
// tests import it (undoRuns.spec.ts).
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import * as Y from 'yjs';
import { headless, type Headless } from './headless';
import { AGAIN, ATOMS, placesIn } from './listRuns';

export interface Dice {
	/** A whole number from 0 up to n, and never n. */
	upTo: (n: number) => number;
	/** Whether something that happens so many times in a hundred does. */
	chance: (percent: number) => boolean;
	pick: <T>(of: readonly T[]) => T;
}

export function dice(seed: number): Dice {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const upTo = (n: number) => Math.floor(next() * n);
	return { upTo, chance: (percent) => next() * 100 < percent, pick: (of) => of[upTo(of.length)] };
}

/** Letters that come once each, so that a lost one, or one out of place, shows. */
export class Letters {
	#next = 0x4e00;
	words(n: number): string {
		let out = '';
		for (let i = 0; i < n; i++) out += String.fromCharCode(this.#next++);
		return out;
	}
	static in(text: string): string {
		return text.replace(/[^\u4e00-\u9fff]/g, '');
	}
}

const LISTS = ['toggleBulletList', 'toggleOrderedList', 'toggleTaskList'] as const;
const BLOCKS = ['toggleBlockquote', 'toggleCodeBlock'] as const;
const MARKS = ['bold', 'italic', 'strike', 'code'] as const;
const TABLE = [
	'addRowAfter',
	'addRowBefore',
	'addColumnAfter',
	'deleteRow',
	'deleteColumn',
	'toggleHeaderRow',
	'mergeCells',
	'splitCell',
	'deleteTable'
] as const;

/** Every place text can be typed. */
function places(doc: PMNode): number[] {
	const out: number[] = [];
	doc.descendants((node, pos) => {
		if (!node.isTextblock) return true;
		out.push(...placesIn(doc, { from: pos + 1, to: pos + 1 + node.content.size }));
		return false;
	});
	return out;
}

/** Puts the cursor somewhere, or picks some text: mostly a little, now and then a lot. */
function pickPlace(h: Headless, d: Dice, range: boolean) {
	const { state, view } = h.editor;
	const all = places(state.doc);
	if (!all.length) return;
	const at = d.upTo(all.length);
	const to = range ? Math.min(all.length - 1, at + 1 + d.upTo(d.chance(15) ? 40 : 5)) : at;
	view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, all[at], all[to])));
}

/** Blocks as they are copied elsewhere and pasted here. */
function pasted(h: Headless, d: Dice, letters: Letters): Slice {
	const { schema } = h.editor;
	const p = (n: number) => schema.nodes.paragraph.create(null, schema.text(letters.words(n)));
	const list = () =>
		schema.nodes.bulletList.create(
			null,
			[p(2), p(3)].map((x) => schema.nodes.listItem.create(null, x))
		);
	const blocks = d.pick([
		() => [p(3)],
		() => [p(2), p(2)],
		() => [p(2), list(), p(1)],
		() => [list()],
		() => [schema.nodes.heading.create({ level: 2 }, schema.text(letters.words(3))), p(2)]
	])();
	const open = d.chance(60) && blocks[0].isTextblock && blocks.at(-1)!.isTextblock ? 1 : 0;
	return new Slice(Fragment.from(blocks), open, open);
}

/** A line break or a picture, mostly in a line with nothing in it, or words that are there already. */
function more(h: Headless, d: Dice): string {
	const { editor } = h;
	pickPlace(h, d, false);
	if (d.chance(40)) {
		const words = d.pick(AGAIN);
		h.type(words);
		return `type "${words}"`;
	}
	const empty: number[] = [];
	editor.state.doc.descendants((node, pos) => {
		if (node.isTextblock && !node.content.size) empty.push(pos + 1);
	});
	if (empty.length && d.chance(75)) editor.commands.setTextSelection(d.pick(empty));
	const atom = d.pick(ATOMS);
	return `${atom.type} ${editor.commands.insertContent(atom)}`;
}

/** One thing somebody does. Returns what it was, for the story of a run that fails. */
export function act(h: Headless, d: Dice, letters: Letters, withMore = false): string {
	const { editor } = h;
	if (withMore && d.chance(25)) return more(h, d);
	const what = d.upTo(100);
	if (what < 42) {
		pickPlace(h, d, d.chance(8));
		const words = letters.words(1 + d.upTo(4));
		h.type(words);
		return `type ${words}`;
	}
	if (what < 55) {
		pickPlace(h, d, true);
		editor.commands.deleteSelection();
		return 'delete';
	}
	if (what < 63) {
		pickPlace(h, d, false);
		return `Enter ${h.press('Enter')}`;
	}
	if (what < 70) {
		pickPlace(h, d, false);
		const key = d.pick(['Backspace', 'Delete']);
		if (h.press(key)) return key;
		const { $from, from } = editor.state.selection;
		const back = key === 'Backspace';
		const all = places(editor.state.doc);
		const last = (pos: number) => all.findLast((x) => x < pos)!;
		const after = (pos: number) => all.find((x) => x > pos)!;
		if (back ? $from.parentOffset > 0 : $from.parentOffset < $from.parent.content.size)
			editor.view.dispatch(
				editor.state.tr.delete(back ? last(from) : from, back ? from : after(from))
			);
		return `${key} one`;
	}
	if (what < 76) {
		pickPlace(h, d, true);
		const mark = d.pick(MARKS);
		editor.commands.toggleMark(mark);
		return mark;
	}
	if (what < 84) {
		pickPlace(h, d, d.chance(50));
		if (d.chance(25)) return `heading ${editor.commands.toggleHeading({ level: 2 })}`;
		const name = d.chance(70) ? d.pick(LISTS) : d.pick(BLOCKS);
		return `${name} ${editor.commands[name]()}`;
	}
	if (what < 88) {
		pickPlace(h, d, false);
		const key = d.pick(['Tab', 'Shift-Tab']);
		return `${key} ${h.press(key)}`;
	}
	if (what < 90) {
		pickPlace(h, d, false);
		return `table ${editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: d.chance(50) })}`;
	}
	if (what < 95) {
		pickPlace(h, d, false);
		const name = d.pick(TABLE);
		return `${name} ${editor.commands[name]()}`;
	}
	pickPlace(h, d, d.chance(20));
	editor.view.dispatch(editor.state.tr.replaceSelection(pasted(h, d, letters)));
	return 'paste';
}

/** A note's lines and words. Bold the other put on somebody's words does not come back with those. */
const plain = (note: string) => note.replace(/<\/?(bold|italic|strike|code)( [^>]*)?>/g, '');

/** The note as it is shown. Bold on a line break or a picture is left out: the live document has no place for it. */
export const json = (h: Headless) =>
	JSON.stringify(h.editor.getJSON(), (_, v) =>
		v?.type === 'hardBreak' || v?.type === 'image' ? { type: v.type } : v
	);

/** A run that went wrong: its seed, and all that was done. */
export class Broken extends Error {
	constructor(seed: number, story: string[], what: string) {
		super(`seed ${seed}, step ${story.length}: ${what}\n${story.slice(-30).join('\n')}`);
	}
}

/**
 * One person alone. Every step undone must give the note as it was before it, and done
 * again as it was after, all the way back and all the way forth.
 */
export function alone(
	seed: number,
	steps: number,
	/** Somebody else types a letter now and then, and takes it out again. */
	visited = false,
	/** With line breaks and pictures too, and words that come again and again. */
	withMore = false
): number {
	const d = dice(seed);
	const letters = new Letters();
	const doc = new Y.Doc();
	doc.clientID = 1 + d.upTo(1000);
	const h = headless(doc);
	const story: string[] = [];
	/** The note at each length of the list of steps that can be undone. */
	const was: string[] = [json(h)];
	const at = () => h.undo.undoStack.length;
	const visitor = new Y.Doc();
	visitor.clientID = 2000 + d.upTo(1000);
	const visit = () => {
		if (!visited || !d.chance(30)) return;
		Y.applyUpdate(visitor, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(visitor)));
		const texts: Y.XmlText[] = [];
		for (const node of visitor.getXmlFragment('default').createTreeWalker(() => true))
			if (node instanceof Y.XmlText) texts.push(node);
		if (!texts.length) return;
		const text = d.pick(texts);
		let place = d.upTo(text.length + 1);
		// No keyboard types inside an emoji.
		const all = (text.toDelta() as { insert: string }[]).map((x) => x.insert).join('');
		if (/[\udc00-\udfff]/.test(all[place] ?? '')) place--;
		text.insert(place, 'x');
		text.delete(place, 1);
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(visitor, Y.encodeStateVector(doc)), 'heard');
		story.push('a visit');
	};
	const same = (what: string) => {
		if (json(h) !== was[at()]) throw new Broken(seed, story, `${what}\n${was[at()]}\n${json(h)}`);
	};
	const back = (key: 'Mod-z' | 'Mod-y', what: string) => {
		const { undoStack, redoStack } = h.undo;
		const [from, to] = key === 'Mod-z' ? [undoStack, redoStack] : [redoStack, undoStack];
		const [n, m, here, now] = [from.length, to.length, at(), json(h)];
		h.press(key);
		// A step that changes nothing is passed over, and is gone from the list.
		const passed = n - from.length - (to.length - m);
		const gone = was.splice(key === 'Mod-z' ? here - passed : here + 1, passed);
		if (gone.some((x) => x !== undefined && x !== now))
			throw new Broken(seed, story, `a step was passed over: ${what}`);
		same(what);
	};
	for (let i = 0; i < steps; i++) {
		visit();
		const what = d.upTo(100);
		if (what < 12) {
			for (let n = 1 + d.upTo(4); n && at(); n--) {
				story.push('undo');
				back('Mod-z', 'undone, it is not as it was');
			}
		} else if (what < 20) {
			for (let n = 1 + d.upTo(4); n && h.undo.redoStack.length; n--) {
				story.push('redo');
				back('Mod-y', 'done again, it is not as it was');
			}
		} else {
			// Some things are done so soon after the last that they are one step with it.
			if (!d.chance(15)) h.undo.stopCapturing();
			const before = at();
			story.push(act(h, d, letters, withMore));
			// Nothing came of it: what was undone can still be done again.
			if (h.undo.redoStack.length) {
				same('nothing was done, and it is not as it was');
				continue;
			}
			// A key can be two steps, as "- " is: typed, and made a list.
			for (let k = before + 1; k < at(); k++) delete was[k];
			was.length = at() + 1;
			was[at()] = json(h);
		}
	}
	while (h.undo.redoStack.length) back('Mod-y', 'done again, it is not as it was');
	for (const way of ['Mod-z', 'Mod-y', 'Mod-z', 'Mod-y'] as const) {
		const stack = way === 'Mod-z' ? h.undo.undoStack : h.undo.redoStack;
		while (stack.length) {
			visit();
			story.push(way);
			back(way, `all ${way === 'Mod-z' ? 'undone' : 'done again'}, it is not as it was`);
		}
	}
	h.close();
	return story.length;
}

interface Person {
	h: Headless;
	/** What each step they can undo, and do again, put in and took out. */
	undo: Change[];
	redo: Change[];
	/** The texts and boxes changed by what they do now. */
	changes: Set<Y.AbstractType<unknown>>;
	/** When somebody else last changed each, and when a step of their own was last passed over. */
	heard: WeakMap<Y.AbstractType<unknown>, number>;
	passed: number;
}
interface Change {
	in: Set<string>;
	out: Set<string>;
	/** The lines it changed, when it changed nothing but words in them, and when it was made. */
	lines?: Y.AbstractType<unknown>[];
	at?: number;
	/**
	 * All there was when what it took out last went, and when what it put in did. Nothing
	 * is known of what the editor tidies up.
	 */
	was?: string;
	is?: string;
}
const lettersOf = (h: Headless) => Letters.in(h.editor.state.doc.textContent);
const said = (h: Headless) => h.doc.getXmlFragment('default').toString();
const less = (a: Iterable<string>, b: Iterable<string>) => {
	const out = new Set(b);
	return [...a].filter((x) => !out.has(x));
};

/**
 * People in one note, who each hear at once of what the others do. Nobody's undo
 * may take or bring back anything but what their own step put in or took out; letters
 * keep their order, and what comes back is where it was among them; all see the same; and
 * a step is only passed over when somebody else has changed its lines since.
 */
export function together(
	seed: number,
	steps: number,
	/** Which of the things done to leave out, to find the least that goes wrong. */
	without: ReadonlySet<number> = new Set(),
	many = 2,
	/**
	 * Whether what comes back is to be where it was, among all that is there still. Not in
	 * the few runs where words of both have gone and come back by turns, and nothing says which
	 * of them was first.
	 */
	order = true,
	withMore = false
): number {
	let d = dice(seed);
	const letters = new Letters();
	const story: string[] = [];
	const people: Person[] = Array.from({ length: many }, (_, i) => {
		const doc = new Y.Doc();
		doc.clientID = 1 + i * 1000 + d.upTo(1000);
		return {
			h: headless(doc),
			undo: [],
			redo: [],
			changes: new Set(),
			heard: new WeakMap(),
			passed: 0
		};
	});
	/** Counts all that happens, to know what came after what. */
	let at = 0;
	for (const p of people)
		p.h.doc.on('afterTransaction', (tr: Y.Transaction) => {
			at++;
			for (const type of tr.changed.keys())
				if (tr.origin === 'heard') p.heard.set(type as Y.AbstractType<unknown>, at);
				else p.changes.add(type as Y.AbstractType<unknown>);
		});
	/** The lines changed by what was just done, when nothing but words in them was. */
	const wordsAlone = ({ changes }: Person) =>
		[...changes].every((x) => x instanceof Y.XmlText) ? [...changes] : undefined;
	/** Whether nobody else has been in the lines of a step, so that it has to go back. */
	const isFree = (p: Person, step: Change, there: string, way: 'undo' | 'redo') => {
		if (!step.lines || p.passed > step.at!) return false;
		if (step.lines.some((x) => x._item!.deleted || (p.heard.get(x) ?? 0) > step.at!)) return false;
		const [came, went] = way === 'undo' ? [step.out, step.in] : [step.in, step.out];
		return [...came].some((x) => !there.includes(x)) || [...went].some((x) => there.includes(x));
	};
	const [a, ...others] = people.map((p) => p.h);
	for (const { h: from } of people)
		from.doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin === 'heard') return;
			for (const { h: to } of people) if (to !== from) Y.applyUpdate(to.doc, u, 'heard');
		});
	// Two people who begin in one empty line at once each make a text in it, and the editor
	// makes one of the two by copying: letters are there twice then, and undo has no part in it.
	let copied = false;
	const holdsTwo = (parent: Y.XmlFragment): boolean =>
		parent
			.toArray()
			.some(
				(x, i, all) =>
					(x instanceof Y.XmlText && all[i + 1] instanceof Y.XmlText) ||
					(x instanceof Y.XmlElement && holdsTwo(x))
			);
	for (const { h } of people)
		h.doc.on('beforeObserverCalls', () => (copied ||= holdsTwo(h.doc.getXmlFragment('default'))));
	const broken = (what: string) =>
		new Broken(seed, story, copied ? `(a line held two texts) ${what}` : what);
	let before = '';
	let there = new Set<string>();
	const check = () => {
		const text = lettersOf(a);
		const stayed = there;
		there = new Set(text);
		// Beside what was done, what the note says after it.
		if (story.length)
			story.push(`${story.pop()!.split('  ')[0]}  ${a.doc.getXmlFragment('default')}`);
		if (there.size !== text.length) throw broken(`a letter is there twice: ${text}`);
		// An empty heading may show as an empty line on one side: the words are what counts.
		for (const b of others)
			if (a.text() !== b.text() || said(a) !== said(b))
				throw broken(`they see two notes:\n${json(a)}\n${json(b)}`);
		if (!a.editor.state.doc.textContent.isWellFormed() || said(a).includes('\ufffd'))
			throw broken('an emoji is broken');
		if (Letters.in(said(a)) !== text) throw broken(`shown is not what is written: ${text}`);
		const stay = [...text].filter((x) => stayed.has(x)).join('');
		const were = [...before].filter((x) => there.has(x)).join('');
		if (stay !== were) throw broken(`those that stay changed places:\n${were}\n${stay}`);
		before = text;
		return text;
	};
	const back = (p: Person, way: 'undo' | 'redo') => {
		const before = check();
		const [from, to] = way === 'undo' ? [p.undo, p.redo] : [p.redo, p.undo];
		// The editor tidies up after what it hears too, now and then in a step of its own.
		const steps = p.h.undo[`${way}Stack`].length;
		while (from.length < steps) from.push({ in: new Set(), out: new Set() });
		from.length = steps;
		p.changes.clear();
		p.h.press(way === 'undo' ? 'Mod-z' : 'Mod-y');
		const now = check();
		const left = p.h.undo[`${way}Stack`].length;
		const taken = from.splice(left);
		const isDone = p.h.undo[way === 'undo' ? 'redoStack' : 'undoStack'].length > to.length;
		// The first of them alone: those under it were made before it, and count on it.
		const passed = taken.length > (isDone ? 1 : 0) ? taken.at(-1) : undefined;
		if (passed && isFree(p, passed, before, way))
			throw broken(`${way} passed a step over that nobody had touched`);
		if (passed) p.passed = ++at;
		const change = {
			in: new Set(taken.flatMap((s) => [...s[way === 'undo' ? 'out' : 'in']])),
			out: new Set(taken.flatMap((s) => [...s[way === 'undo' ? 'in' : 'out']]))
		};
		const lost = less(less(before, now), change.out);
		const come = less(less(now, before), change.in);
		// What comes back is on the same side of all the others as it was. Where those have gone
		// away and come back since, by turns, there is not always a way to tell.
		const then = taken[0]?.[way === 'undo' ? 'was' : 'is'] ?? '';
		const [had, has] = [new Set(then), new Set(now)];
		const stood = [...then].filter((x) => has.has(x)).join('');
		const stand = [...now].filter((x) => had.has(x)).join('');
		if (lost.length) throw broken(`${way} took ${lost} too:\n${before}\n${now}`);
		if (come.length) throw broken(`${way} brought ${come} too:\n${before}\n${now}`);
		if (order && stood !== stand) throw broken(`${way} put it elsewhere:\n${stood}\n${stand}`);
		// Those that came to nothing are gone: the one that did something can be turned back.
		if (isDone) {
			// It may be in another line than it was.
			taken[0].lines = wordsAlone(p);
			taken[0].at = at;
			taken[0][way === 'undo' ? 'is' : 'was'] = before;
			to.push(taken[0]);
			// The editor tidies a table left without a cell, in a step of its own.
			while (p.h.undo[way === 'undo' ? 'redoStack' : 'undoStack'].length > to.length)
				to.push({ in: new Set(), out: new Set() });
		}
	};
	for (let i = 0; i < steps; i++) {
		// Each from dice of its own, so that leaving one out leaves the others as they are.
		d = dice(seed * 1000 + i);
		if (without.has(i)) continue;
		const who = d.upTo(many);
		const p = people[who];
		const what = d.upTo(100);
		if (what < 14 && p.undo.length) {
			story.push(`${who} undo`);
			back(p, 'undo');
		} else if (what < 22 && p.redo.length) {
			story.push(`${who} redo`);
			back(p, 'redo');
		} else {
			p.h.undo.stopCapturing();
			const before = check();
			p.changes.clear();
			story.push(`${who} ${act(p.h, d, letters, withMore)}`);
			const now = check();
			if (p.h.undo.redoStack.length) continue;
			p.redo = [];
			const last = { in: new Set(less(now, before)), out: new Set(less(before, now)) };
			const n = p.h.undo.undoStack.length;
			const isOne = n === p.undo.length + 1;
			while (p.undo.length < n) p.undo.push({ in: new Set(), out: new Set() });
			if (isOne) [p.undo[n - 1].lines, p.undo[n - 1].at] = [wordsAlone(p), at];
			// Which of two steps in one key did it is not told apart: either may.
			for (const s of p.undo.slice(-2)) {
				for (const x of last.in) s.in.add(x);
				for (const x of last.out) s.out.add(x);
				[s.was, s.is] = [s.was ?? before, now];
			}
		}
	}
	// All of one person's, with nothing from the other in between, gives the note back.
	for (const p of people) {
		const note = () => plain(p.h.doc.getXmlFragment('default').toString());
		const all = (way: 'undo' | 'redo') => {
			while (p.h.undo[`${way}Stack`].length) {
				story.push(`${people.indexOf(p)} ${way}, all of theirs`);
				back(p, way);
			}
		};
		all('redo');
		const was = note();
		all('undo');
		all('redo');
		if (note() !== was)
			throw broken(`undone and done again, it is not as it was:\n${was}\n${note()}`);
	}
	for (const way of ['undo', 'redo', 'undo', 'redo'] as const)
		for (const p of people)
			while (p.h.undo[`${way}Stack`].length) {
				story.push(`${people.indexOf(p)} ${way}, all of them`);
				back(p, way);
			}
	for (const p of people) p.h.close();
	return story.length;
}

/** Leaves out all a broken run can do without, and says what is left. */
export function least(run: (without: ReadonlySet<number>) => unknown, steps: number): string {
	const kind = (without: ReadonlySet<number>) => {
		try {
			run(without);
			return '';
		} catch (err) {
			return err instanceof Error ? err.message : String(err);
		}
	};
	const sort = (m: string) => m.split('\n')[0].replace(/^seed.*?: |[\u4e00-\u9fff,]/g, '');
	let without = new Set<number>();
	let said = kind(without);
	for (let size = Math.ceil(steps / 2); size; size = size === 1 ? 0 : Math.ceil(size / 2))
		for (let i = 0; i < steps; i += size) {
			const more = new Set(without);
			for (let k = i; k < i + size; k++) more.add(k);
			const now = more.size > without.size ? kind(more) : '';
			if (!now || sort(now) !== sort(said)) continue;
			without = more;
			said = now;
		}
	return said;
}

/**
 * Two people who hear of each other late: now and then, or after a long while without a
 * connection. What both did to one line at once can be there twice by then, undo or no
 * undo, so what is asked is less: that they end up with the same note, and that all of a
 * person's steps undone and done again, with nothing arriving in between, change nothing.
 */
export function apart(seed: number, steps: number, withMore = false): number {
	const d = dice(seed);
	const letters = new Letters();
	const story: string[] = [];
	const people = [0, 1].map((i) => {
		const doc = new Y.Doc();
		doc.clientID = 1 + i * 1000 + d.upTo(1000);
		return { h: headless(doc), waiting: [] as Uint8Array[] };
	});
	people.forEach((p, i) =>
		p.h.doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin !== 'heard') people[1 - i].waiting.push(u);
		})
	);
	const broken = (what: string) => new Broken(seed, story, what);
	const note = (h: Headless) => h.doc.getXmlFragment('default').toString();
	const hear = (i: number, all: boolean) => {
		const { h, waiting } = people[i];
		if (!waiting.length) return;
		const some = waiting.splice(0, all ? waiting.length : 1 + d.upTo(waiting.length));
		story.push(`${i} hears ${some.length}`);
		if (d.chance(50)) Y.applyUpdate(h.doc, Y.mergeUpdates(some), 'heard');
		else for (const u of some) Y.applyUpdate(h.doc, u, 'heard');
	};
	const meet = () => {
		// An editor may tidy up what it hears, and the other hears of that.
		for (let n = 0; people.some((p) => p.waiting.length); n++) {
			if (n > 20) throw broken('they never agree');
			for (const i of [0, 1]) hear(i, true);
		}
		const [a, b] = people.map((p) => p.h);
		if (note(a) !== note(b)) throw broken(`they have two notes:\n${note(a)}\n${note(b)}`);
		if (said(a) !== said(b)) throw broken(`they see two notes:\n${json(a)}\n${json(b)}`);
	};
	/** How often they hear of each other, of a hundred steps. */
	const often = d.pick([60, 25, 5]);
	for (let i = 0; i < steps; i++) {
		if (d.chance(often)) hear(d.upTo(2), d.chance(50));
		const who = d.upTo(2);
		const { h } = people[who];
		const what = d.upTo(100);
		if (what < 14) story.push(`${who} undo ${h.press('Mod-z')}`);
		else if (what < 22) story.push(`${who} redo ${h.press('Mod-y')}`);
		else {
			if (!d.chance(15)) h.undo.stopCapturing();
			story.push(`${who} ${act(h, d, letters, withMore)}`);
		}
		if (d.chance(5)) meet();
	}
	const all = (h: Headless, way: 'undo' | 'redo') => {
		while (h.undo[`${way}Stack`].length) h.press(way === 'undo' ? 'Mod-z' : 'Mod-y');
	};
	for (const met of [false, true]) {
		if (met) meet();
		people.forEach(({ h }, i) => {
			all(h, 'redo');
			const was = plain(note(h));
			all(h, 'undo');
			all(h, 'redo');
			story.push(`${i} undoes all and does all again`);
			if (plain(note(h)) !== was)
				throw broken(`undone and done again, it is not as it was:\n${was}\n${plain(note(h))}`);
		});
	}
	meet();
	for (const p of people) p.h.close();
	return story.length;
}
