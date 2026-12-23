// Two people who write, split, merge, move and undo at random, offline and on:
// what the tests of coming together run. Everything is drawn from the seed, the
// IDs too, so a history that goes wrong goes wrong the same way each time.
import { TextSelection } from '@tiptap/pm/state';
import { deleteAcross } from '../across';
import { Manuscript } from '../manuscript';
import { Hub, type MemorySource } from '../memory';
import { random, Writer } from '../sample';
import type { BookSource, LostText } from '../source';

const put = (ms: Manuscript, pos: number) =>
	ms.view.dispatch(ms.state.tr.setSelection(TextSelection.create(ms.state.doc, pos)));

/** Somewhere in the book, but not inside one of the numbered words. */
function anywhere(ms: Manuscript, r: () => number): number {
	const lines: { pos: number; text: string }[] = [];
	ms.state.doc.descendants((n, pos) => {
		if (n.isTextblock) lines.push({ pos: pos + 1, text: n.textContent });
		return !n.isTextblock;
	});
	const line = lines[Math.floor(r() * lines.length)];
	let at = Math.floor(r() * (line.text.length + 1));
	const open = line.text.lastIndexOf('<', at - 1);
	if (open >= 0 && !line.text.slice(open, at).includes('>')) at = open;
	return line.pos + at;
}

/** Does one thing to the book, by a number from 0 to 1. Under 0.75, nothing that deletes. */
function wander(ms: Manuscript, r: () => number, what: number, tag: string, words: Set<string>) {
	const pos = anywhere(ms, r);
	const { structure } = ms;
	const id = String(ms.state.doc.resolve(pos).node(1).attrs.id);
	if (what < 0.45) {
		// Each word typed has a number of its own, so that none can go unseen.
		const word = `<${tag}${words.size}>`;
		words.add(word);
		ms.view.dispatch(ms.state.tr.insertText(word, pos));
	} else if (what < 0.53) {
		put(ms, pos);
		ms.editor.commands.splitBlock();
	} else if (what < 0.6) {
		put(ms, pos);
		structure.split();
	} else if (what < 0.67) structure.mergeBack(id);
	else if (what < 0.75) {
		const chapters = ms.placed().filter((p) => p.row.kind === 'chapter');
		const to = chapters[Math.floor(r() * chapters.length)];
		if (ms.placed().find((p) => p.row.id === id)!.row.kind === 'scene')
			structure.move(id, { parentId: to.row.id, before: null, after: null });
	} else if (what < 0.82) {
		const to = Math.min(ms.state.doc.resolve(pos).end(), pos + Math.floor(r() * 12));
		if (to > pos) ms.view.dispatch(ms.state.tr.delete(pos, to));
	} else if (what < 0.85) {
		const to = anywhere(ms, r);
		ms.view.dispatch(deleteAcross(ms.state.tr, Math.min(pos, to), Math.max(pos, to)));
	} else if (what < 0.95) ms.undo();
	else ms.redo();
}

/**
 * What the page has but for one thing it alone may: a chapter of scenes whose
 * own words were all deleted keeps an empty line for as long as the cursor on
 * that device is in it, so it is on one page and not on the other.
 */
function sections(ms: Manuscript) {
	const out: { id: string; text: unknown }[] = [];
	ms.state.doc.forEach((n) => {
		const id = String(n.attrs.id);
		const holds = ms.placed().find((p) => p.row.id === id)?.holds;
		if (holds && id === ms.here && !ms.hasText(id)) return;
		out.push({ id, text: n.toJSON() });
	});
	return out;
}

/** The first way two copies of the book differ, or either from its documents; null when none. */
export function difference(a: Manuscript, b: Manuscript): string | null {
	for (const [who, ms] of [
		['a', a],
		['b', b]
	] as const) {
		const bad = ms.disagreements();
		if (bad.length) return `${who}'s page is not what its documents say: ${bad.join(' ')}`;
	}
	const [one, two] = [sections(a), sections(b)];
	const ids = (all: { id: string }[]) => all.map((s) => s.id).join(' ');
	if (ids(one) !== ids(two)) return `not the same sections: ${ids(one)} and ${ids(two)}`;
	for (const [i, s] of one.entries())
		if (JSON.stringify(s) !== JSON.stringify(two[i]))
			return `not the same text: ${JSON.stringify(s)} and ${JSON.stringify(two[i])}`;
	return null;
}

export interface Run {
	/** What was wrong, or null. */
	wrong: string | null;
	words: number;
	a: Side;
	b: Side;
}
export interface Side {
	ms: Manuscript;
	source: BookSource;
	lost: LostText[];
}
/** Two people with one book open, and how they go offline and come back. */
export interface World {
	a: Side;
	b: Side;
	turn(who: Side, on: boolean): void | Promise<void>;
	/** Sends what waits to be sent, where that is not done as it is made. */
	pass?(): Promise<void>;
}

/** Opens a book as a person does, and keeps what is said to be lost. */
export async function openSide(source: BookSource, userId: string): Promise<Side> {
	// Undo gathers by the clock, which a busy machine makes a matter of chance.
	const ms = await Manuscript.open(source, { capture: 1e9, userId });
	const lost: LostText[] = [];
	ms.on('lost', (l) => lost.push(l));
	// The sections far from the cursor come a little later, once it is laid out.
	ms.layOut();
	for (let i = 0; !ms.complete; i++) {
		if (i > 2000) throw new Error('The book never came whole.');
		await new Promise((done) => setTimeout(done));
	}
	return { ms, source, lost };
}

/** Writes the book they start from. */
export function firstBook(hub: Hub) {
	const maker = hub.join({ id: 'x', name: '', color: 'gray' });
	const w = new Writer(maker);
	const one = w.add('chapter', null, 'One');
	w.add('scene', one, '', ['First scene.', 'Its second line.']);
	w.add('scene', one, '', ['Second scene.', 'More of it.', 'Its end.']);
	w.add('scene', one, '', ['Third scene.']);
	w.add('chapter', null, 'Two', ['No scenes here.', 'Only words.']);
	maker.leave();
}

/** Both in memory. sync/bookLoop.spec.ts has one with the app's own engine. */
export async function inMemory(seed: number): Promise<World> {
	const hub = new Hub('en-US', random(seed ^ 0x5eed));
	firstBook(hub);
	const join = (id: string) => openSide(hub.join({ id, name: id, color: 'blue' }), id);
	return {
		a: await join('anna'),
		b: await join('ben'),
		turn(who, on) {
			const source = who.source as MemorySource;
			if (source.online !== on) source.online = on;
		}
	};
}

/** The section the cursor is in. */
const at = (ms: Manuscript): string | null => {
	const { $head } = ms.state.selection;
	return $head.depth ? String($head.node(1).attrs.id) : null;
};
/**
 * Lets changes from elsewhere come in, and says whose cursor they took out of a
 * section that is still there: what is typed next would go in another scene.
 */
async function arriving(who: Side[], change: () => unknown): Promise<string | null> {
	const was = who.map(({ ms }) => at(ms));
	await change();
	for (const [i, { ms }] of who.entries())
		if (was[i] && at(ms) !== was[i] && ms.find(was[i]))
			return `the cursor went from ${was[i]} to ${at(ms)}`;
	return null;
}

/** Everything there is to do, each online or not as it comes. They end with the same book. */
export async function together(seed: number, steps = 400, world = inMemory): Promise<Run> {
	const w = await world(seed);
	const { a, b } = w;
	const r = random(seed);
	const words = new Set<string>();
	const done = (wrong: string | null): Run => ({ wrong, words: words.size, a, b });
	for (let i = 0; i < steps; i++) {
		let moved: string | null = null;
		if (r() < 0.08) moved ??= await arriving([a, b], () => w.turn(a, r() < 0.5));
		if (r() < 0.08) moved ??= await arriving([a, b], () => w.turn(b, r() < 0.5));
		const one = r() < 0.5;
		moved ??= await arriving([one ? b : a], () =>
			wander(one ? a.ms : b.ms, r, r(), one ? 'a' : 'b', words)
		);
		moved ??= await arriving([a, b], () => w.pass?.());
		if (moved) return done(`step ${i}: ${moved}`);
		if (i % 20 === 0)
			for (const { ms } of [a, b])
				if (ms.disagreements().length)
					return done(`step ${i}: a page is not what its documents say`);
	}
	await w.turn(a, true);
	await w.turn(b, true);
	await w.pass?.();
	const differ = difference(a.ms, b.ms);
	if (differ) return done(differ);
	if (JSON.stringify(a.source.sections()) !== JSON.stringify(b.source.sections()))
		return done('not the same outline');
	return done(null);
}

/** Both offline, then both on, over and over, deleting nothing. Every word is on the page or among the lost. */
export async function keeping(seed: number, rounds = 12, world = inMemory): Promise<Run> {
	const w = await world(seed);
	const { a, b } = w;
	const r = random(seed);
	const words = new Set<string>();
	const done = (wrong: string | null): Run => ({ wrong, words: words.size, a, b });
	for (let round = 0; round < rounds; round++) {
		await w.turn(a, false);
		await w.turn(b, false);
		for (let i = 0; i < 24; i++)
			wander(i % 2 ? a.ms : b.ms, r, r() * 0.75, i % 2 ? 'a' : 'b', words);
		const moved = await arriving([a, b], async () => {
			await w.turn(a, true);
			await w.turn(b, true);
			await w.pass?.();
		});
		if (moved) return done(`round ${round}: ${moved}`);
		const differ = difference(a.ms, b.ms);
		if (differ) return done(`round ${round}: ${differ}`);
		const { doc } = a.ms.state;
		const there = doc.textBetween(0, doc.content.size, ' ');
		// Each device saves what its own person wrote, and only that.
		const said = [a, b]
			.flatMap(({ ms, lost }) => lost.filter((l) => l.author === ms.options.userId))
			.map((l) => l.text)
			.join(' ');
		const gone = [...words].filter((x) => !there.includes(x) && !said.includes(x));
		if (gone.length) return done(`round ${round}: gone, and not among the lost: ${gone.join(' ')}`);
	}
	return done(null);
}

/**
 * One takes back and does again what they wrote, over and over, while the other
 * writes, each online or not as it comes and nobody deleting. Undo never takes a
 * word of the other's, and doing it all again brings back every word of one's own.
 */
export async function undoing(seed: number, rounds = 10, world = inMemory): Promise<Run> {
	const w = await world(seed);
	const { a, b } = w;
	const r = random(seed);
	const words = new Set<string>();
	const done = (wrong: string | null): Run => ({ wrong, words: words.size, a, b });
	const missing = (tag: string) => {
		const { doc } = a.ms.state;
		const there = doc.textBetween(0, doc.content.size, ' ');
		// What b wrote offline in a paragraph that a took back meanwhile has lost its
		// place, and each device saves what its own person wrote.
		const { ms, lost } = tag === 'a' ? a : b;
		const said = lost
			.filter((l) => l.author === ms.options.userId)
			.map((l) => l.text)
			.join(' ');
		return [...words]
			.filter((x) => x.startsWith(`<${tag}`) && !there.includes(x) && !said.includes(x))
			.join(' ');
	};
	for (let round = 0; round < rounds; round++) {
		await w.turn(a, r() < 0.5);
		await w.turn(b, r() < 0.5);
		for (let i = 0; i < 20; i++) {
			const what = r();
			if (what < 0.5) wander(b.ms, r, r() * 0.53, 'b', words);
			else if (what < 0.8) wander(a.ms, r, r() * 0.53, 'a', words);
			else if (what < 0.92) a.ms.undo();
			else a.ms.redo();
		}
		await w.turn(a, true);
		await w.turn(b, true);
		await w.pass?.();
		const taken = missing('b');
		if (taken) return done(`round ${round}: undo took the other's words: ${taken}`);
	}
	// What was undone before something new was written is gone for good.
	while (a.ms.redo());
	const had = missing('a');
	let steps = 0;
	while (a.ms.undo()) steps++;
	await w.pass?.();
	const taken = missing('b');
	if (taken) return done(`undone to the start: the other's words are gone: ${taken}`);
	for (; steps; steps--) a.ms.redo();
	await w.pass?.();
	if (missing('a') !== had) return done(`done again: gone ${missing('a')}, and before ${had}`);
	return done(difference(a.ms, b.ms));
}

/** Runs one kind of history after another for a while, and says which went wrong. */
export async function loop(
	name: string,
	history: (seed: number) => Promise<Run>,
	{ seconds, from }: { seconds: number; from: number }
): Promise<string[]> {
	const until = performance.now() + seconds * 1000;
	const bad: string[] = [];
	let seed = from;
	for (; performance.now() < until; seed++) {
		let wrong: string | null;
		try {
			const run = await history(seed);
			wrong = run.wrong;
			run.a.ms.destroy();
			run.b.ms.destroy();
		} catch (err) {
			wrong = `threw ${(err as Error).stack}`;
		}
		if (wrong) bad.push(`seed ${seed}: ${wrong.slice(0, 700)}`);
	}
	console.log(`${name}: ${seed - from} histories from ${from}, ${bad.length} bad`);
	for (const b of bad.slice(0, 40)) console.log(b);
	return bad;
}

/**
 * One undoes and redoes while the other deletes often, whole lines too: undo has
 * to pass over steps that come to nothing by then, and may take no word that
 * nobody deleted. A word that lost its place counts when it is not said to be lost.
 */
export async function deleting(seed: number, rounds = 10, world = inMemory): Promise<Run> {
	const w = await world(seed);
	const { a, b } = w;
	const r = random(seed);
	const words = new Set<string>();
	const deleted = new Set<string>();
	const done = (wrong: string | null): Run => ({ wrong, words: words.size, a, b });
	const page = (ms: Manuscript) => ms.state.doc.textBetween(0, ms.state.doc.content.size, ' ');
	const missing = () => {
		const [one, two] = [page(a.ms), page(b.ms)];
		const said = [...a.lost, ...b.lost].map((l) => l.text).join(' ');
		return [...words]
			.filter((x) => x.startsWith('<b') && !deleted.has(x))
			.filter((x) => !one.includes(x) && !two.includes(x) && !said.includes(x))
			.join(' ');
	};
	/** Deletes the whole line somewhere, and its paragraph with it where another is left. */
	const line = (ms: Manuscript) => {
		const { state, view } = ms;
		const $at = state.doc.resolve(anywhere(ms, r));
		const whole = $at.node(1).childCount > 1;
		view.dispatch(
			whole ? state.tr.delete($at.before(), $at.after()) : state.tr.delete($at.start(), $at.end())
		);
	};
	/** Does one thing, and notes the words that person took away by it. */
	const one = (who: Side, deletes: number) => {
		const was = page(who.ms);
		const tag = who === a ? 'a' : 'b';
		if (r() >= deletes) wander(who.ms, r, r() * 0.53, tag, words);
		else if (r() < 0.4) line(who.ms);
		else wander(who.ms, r, 0.75 + r() * 0.1, tag, words);
		const now = page(who.ms);
		for (const x of words) if (was.includes(x) && !now.includes(x)) deleted.add(x);
	};
	for (let round = 0; round < rounds; round++) {
		await w.turn(a, r() < 0.5);
		await w.turn(b, r() < 0.5);
		for (let i = 0; i < 20; i++) {
			const what = r();
			if (what < 0.4) one(b, 0.4);
			else if (what < 0.65) one(a, 0.15);
			else if (what < 0.87) a.ms.undo();
			else a.ms.redo();
		}
		await w.turn(a, true);
		await w.turn(b, true);
		await w.pass?.();
		const gone = missing();
		if (gone) return done(`round ${round}: gone, and nobody deleted them: ${gone}`);
	}
	while (a.ms.undo());
	await w.pass?.();
	const gone = missing();
	if (gone) return done(`undone to the start: gone, and nobody deleted them: ${gone}`);
	return done(difference(a.ms, b.ms));
}
