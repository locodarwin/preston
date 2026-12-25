// Two people at one line. When somebody makes a line a heading, cuts it in two or moves it
// into a list, its words are written again elsewhere (moves.ts), and what another person was
// typing among them stays behind: in a line that is deleted, or in the wrong half. The change
// says where every letter went, so whoever typed has their letters go after the ones they
// were typed beside, on their own device, as soon as the two meet, be that days later.
//
// And when both did something of the kind to the same line, it is there twice then. The copy
// of the one whose change comes second goes, and what they have typed in it since moves to
// the other. Which one is second is the same on every device.
import * as Y from 'yjs';
import {
	elementOf,
	hasSeen,
	idOf,
	isFirst,
	isInline,
	isLine,
	itemAt,
	linesIn,
	lineTo,
	Moves,
	movesOf,
	note,
	unitsOf,
	type Letter,
	type Move,
	type Unit
} from './moves';
import { seenBy } from './kept';

const keyOf = ({ client, clock }: Letter) => `${client}:${clock}`;
const same = (a: Letter, b: Letter) => a.client === b.client && a.clock === b.clock;
const ITEMS: Record<string, string> = {
	bulletList: 'listItem',
	orderedList: 'listItem',
	taskList: 'taskItem'
};
const isItem = (el: unknown) =>
	el instanceof Y.XmlElement && Object.values(ITEMS).includes(el.nodeName);
/** What holds lines and lists. */
const HOLDS = /^(listItem|taskItem|blockquote|callout|column|tableCell|tableHeader|fold)$/;
const isSpace = (u: Unit) => u.char !== null && /\s/.test(u.char);

type Side = 'before' | 'after';
/** What becomes of a letter that was there: another change took it along, or it is where it was. */
interface Anchor {
	home: Letter | null;
	move?: Move;
}

interface Twin extends Anchor {
	/** What it was last, if it is nowhere now but will be again. */
	last?: Letter;
}
interface ReadLine {
	line: Y.XmlElement;
	isGone: boolean;
	units: Unit[];
	anchors: (Anchor | null)[];
	/** Where the first is of what was there twice. */
	twin?: Letter;
}

/** Everything one meeting of two people's changes has moved. */
class Meeting {
	readonly all: Parameters<typeof note>[1] = [];
	readonly #twins: Parameters<typeof note>[1] = [];
	readonly #turn: number;
	readonly moved = new Set<string>();
	readonly #later: [Unit, Letter][] = [];
	/** Letters written again here. */
	#now = new Map<string, Letter>();
	/** Lines written again here. */
	readonly #lines = new Map<Y.XmlElement, Y.XmlElement>();
	#went: ReturnType<typeof Y.createDeleteSet>;

	constructor(
		readonly frag: Y.XmlFragment,
		readonly moves: Moves,
		readonly fresh: Move[],
		readonly mine: (client: number) => boolean,
		readonly tr: Y.Transaction,
		/** Whether it is a while after the changes came. */
		readonly isAfter = false
	) {
		this.#went = Y.mergeDeleteSets([tr.deleteSet]);
		this.#turn = 1 + Math.max(0, ...fresh.map((m) => m.turn ?? 0));
	}
	get #doc() {
		return this.frag.doc!;
	}
	#wasThere = (item: Y.Item) => !item.deleted || Y.isDeleted(this.#went, item.id);
	/**
	 * Two devices that hear each other at the same moment each move what they have beside what
	 * the other one is just moving. After a few turns only what is gone is written again, and
	 * nothing is taken from where it is, so that there is an end to it.
	 */
	get #isLate() {
		return this.#turn > 4;
	}
	#isNew = (l: Letter) => l.clock >= (this.tr.beforeState.get(l.client) ?? 0);
	/** Written here by us, when somebody whose change has just come had not had it. */
	#isOurs = (l: Letter) => this.mine(l.client) && this.fresh.some((m) => !hasSeen(this.#doc, m, l));

	run() {
		const { lines, blocks } = this.#affected();
		// What is there twice goes first, before anything is put among it.
		const read = lines.map((line) => this.#read(line));
		for (const one of read) this.#line(one);
		for (const el of blocks) this.#block(el);
		for (const [u, last] of this.#later) {
			const home = this.#nowAt(last);
			if (this.moves.isThere(home)) this.#toHome(u, home, this.#twins);
		}
		this.end();
	}
	/** Notes what went where. */
	end() {
		note(this.frag, this.all, { turn: this.#turn });
		note(this.frag, this.#twins, { turn: this.#turn, twins: true });
	}

	/** Puts letters beside what became of the ones they were typed at. */
	bring(strays: Stray[]) {
		for (const { client, clock, text, left, right } of strays) {
			if (this.moves.next({ client, clock }).length || this.#now.has(keyOf({ client, clock })))
				continue;
			const at = (letter: Letter | null) => letter && this.moves.home(this.#nowAt(letter));
			const before = at(left);
			const by = before ?? at(right);
			if (!by) continue;
			const run = text
				.split('')
				.map((char, i) => ({ client, clock: clock + i, char, gone: true, marks: {} }));
			this.#put(run, by, before ? 'after' : 'before');
		}
	}

	/** The lines we wrote in, and the drawings and the like we put in, first to last. */
	#affected() {
		const lines = new Set<Y.XmlElement>();
		const blocks: Y.XmlElement[] = [];
		for (const [client, structs] of this.#doc.store.clients) {
			if (!this.mine(client)) continue;
			const from = Math.min(
				...this.fresh.map((m) => seenBy(this.#doc, m).get(client)),
				Y.getState(this.#doc.store, client)
			);
			if (from >= Y.getState(this.#doc.store, client)) continue;
			for (let i = Y.findIndexSS(structs, from); i < structs.length; i++) {
				const item = structs[i];
				if (!(item instanceof Y.Item) || !this.#wasThere(item)) continue;
				const el = elementOf(item);
				const holder = item.parent instanceof Y.AbstractType ? item.parent : null;
				if (item.content instanceof Y.ContentString && holder instanceof Y.XmlText) {
					const line = holder.parent;
					if (line instanceof Y.XmlElement && isLine(line)) lines.add(line);
				} else if (el && isInline(el)) {
					if (holder instanceof Y.XmlElement && isLine(holder)) lines.add(holder);
				} else if (el && item.deleted && !el._start && !isLine(el) && !ITEMS[el.nodeName])
					blocks.push(el);
			}
		}
		if (lines.size < 2) return { lines: [...lines], blocks };
		const inOrder: Y.XmlElement[] = [];
		linesIn(this.frag, (line) => void (lines.has(line) && inOrder.push(line)));
		return { lines: inOrder, blocks };
	}

	/** What a line held, and what became of all in it that isn't newly ours. */
	#read(line: Y.XmlElement): ReadLine {
		const isGone = !!line._item!.deleted;
		const units = unitsOf(line, this.#wasThere).filter(
			(u) => (u.char !== null || u.el) && (!u.gone || Y.isDeleted(this.#went, u as unknown as Y.ID))
		);
		const twins: [Unit, Letter][] = [];
		const anchors = units.map((u): Anchor | null => {
			if (this.#isOurs(u) && !(u.gone && this.moves.home(u))) {
				const twin = this.#twinOf(u);
				if (!twin) return null;
				if (twin.home) twins.push([u, twin.home]);
				else this.#later.push([u, twin.last!]);
				return twin;
			}
			// What came just now is nothing that anything here was typed beside.
			if (!u.gone) return { home: this.#isNew(u) ? null : u };
			const home = this.moves.home(u);
			const move = home && this.moves.next(u).find((x) => this.fresh.includes(x.move))?.move;
			return { home, move: move || undefined };
		});
		for (const [u, home] of twins) this.#toHome(u, home, this.#twins);
		if (!isGone) this.#drop(twins.map(([u]) => u));
		return { line, isGone, units, anchors, twin: twins[0]?.[1] };
	}
	#line({ line, isGone, units: was, anchors, twin }: ReadLine) {
		// Some of it may have been written again since, with another line.
		const units = was.map((u) => {
			const now = this.#nowAt(u);
			if (now === u) return u;
			const holder = itemAt(this.#doc, now)!.parent;
			return { ...u, ...now, text: holder instanceof Y.XmlText ? holder : undefined, gone: false };
		});
		const says = (a: Anchor | null) => !!a?.home;
		for (let i = 0; i < units.length; i++) {
			if (anchors[i]) continue;
			const run = [units[i]];
			const before = anchors.slice(0, i).findLast(says);
			while (i + 1 < units.length && !says(anchors[i + 1])) if (!anchors[++i]) run.push(units[i]);
			const after = anchors.slice(i + 1).find(says);
			// What was typed in a text that is gone has a line of its own still when it stood in one:
			// with the line break that went too, or it would run into the words beside it.
			if (!isGone && run[0].gone) {
				const isBreak = (u: Unit) => u.gone && u.el?.nodeName === 'hardBreak';
				const [first, last] = [units.indexOf(run[0]), units.indexOf(run.at(-1)!)];
				const breakAt = (at: number, by: 1 | -1): Unit[] => {
					for (; at >= 0 && at < units.length && !says(anchors[at]); at += by)
						if (isBreak(units[at])) return [units[at]];
					return [];
				};
				if (before) run.unshift(...breakAt(first - 1, -1));
				if (after) run.push(...breakAt(last + 1, 1));
			}
			let by = before ?? after ?? null;
			if (!by) {
				if (isGone) this.#whole(line, run);
				else if (run[0].gone) this.#again(line, run);
				continue;
			}
			let side: Side = before ? 'after' : 'before';
			if (
				!isGone &&
				!run[0].gone &&
				(this.#isLate || !by.move || hasSeen(this.#doc, by.move, run[0]))
			)
				[by, side] = this.#isLate || this.isAfter ? [null, side] : this.#pushedFrom(units, run);
			if (!by) continue;
			const home = this.#nowAt(by.home!);
			if (this.#isBeside(run, home, side)) continue;
			this.#put(run, home, side);
			if (!isGone) this.#drop(run);
		}
		if (twin && !isGone) this.#prune(line, this.#lineAt(this.#nowAt(twin)));
	}

	/** The same letter as somebody else has it, who did something to its line at the same time. */
	#twinOf(u: Unit): Twin | null {
		const seen = new Set<string>();
		const look = (at: Letter): Twin | null => {
			if (seen.has(keyOf(at))) return null;
			seen.add(keyOf(at));
			for (const { from, move } of this.moves.before(at)) {
				for (const other of this.moves.next(from)) {
					if (other.move === move || same(other.to, at)) continue;
					if (!u.gone && !isFirst(other.move, move)) continue;
					const home = this.moves.home(other.to);
					if (home && !same(home, u)) return { home, move: other.move };
					// Both went with the line they were in, and only one is written again.
					const last = !home && isFirst(other.move, move) && this.#lastOf(other.to);
					if (last && !same(last, u)) return { home: null, last, move: other.move };
				}
				const further = look(from);
				if (further) return further;
			}
			return null;
		};
		return look(u);
	}

	/**
	 * What we typed at the end of a line, when another line was joined to it at the same time,
	 * may be after that one, and what we typed at the start before one joined there: which
	 * comes first is chance. Gives the end or the start it was typed at.
	 */
	#pushedFrom(units: Unit[], run: Unit[]): [Anchor | null, Side] {
		const isJoined = (u: Unit | undefined) =>
			!!u &&
			this.moves
				.before(u)
				.some(
					({ from, move }) =>
						this.fresh.includes(move) &&
						!hasSeen(this.#doc, move, run[0]) &&
						itemAt(this.#doc, from)?.parent !== u.text
				);
		const first = units.indexOf(run[0]);
		const last = units.indexOf(run.at(-1)!);
		for (const [from, by, side] of [
			[first - 1, -1, 'after'],
			[last + 1, 1, 'before']
		] as const) {
			let at: number = from;
			while (isJoined(units[at])) at += by;
			const home = at === from ? undefined : units[at];
			if (home && !home.gone && !this.#isOurs(home)) return [{ home }, side];
		}
		return [null, 'after'];
	}
	/** What a letter was last, if that is ours and has gone only now. */
	#lastOf(letter: Letter): Letter | null {
		const seen = new Set<string>();
		let at = letter;
		for (let next: Letter | undefined = at; next; next = this.moves.next(at)[0]?.to) {
			if (seen.has(keyOf(next))) return null;
			seen.add(keyOf(next));
			at = next;
		}
		const item = itemAt(this.#doc, at);
		return item && this.#wasThere(item) && this.#isOurs(at) ? at : null;
	}
	/** Whether some letters are right beside another already. */
	#isBeside(run: Unit[], to: Letter, side: Side): boolean {
		if (run.some((u) => u.gone)) return false;
		const item = itemAt(this.#doc, side === 'after' ? run[0] : run.at(-1)!);
		const other = itemAt(this.#doc, to);
		if (!item || !other || item.parent !== other.parent) return false;
		const [a, b] = [this.#indexOf(to), this.#indexOf(side === 'after' ? run[0] : run.at(-1)!)];
		return side === 'after' ? b === a + 1 : b === a - 1;
	}

	/** Notes that a letter is elsewhere now. */
	#toHome(u: Letter, to: Letter, all = this.all) {
		const holder = itemAt(this.#doc, to)!.parent as Y.AbstractType<unknown>;
		all.push([
			{ client: u.client, clock: u.clock },
			{ client: to.client, clock: to.clock, type: holder._item && idOf(holder._item) }
		]);
		this.moved.add(keyOf(u));
		if (all === this.all) this.#now.set(keyOf(u), { client: to.client, clock: to.clock });
	}
	/** Where a letter is that may have been written again here. */
	#nowAt<L extends Letter>(letter: L): L | Letter {
		let at: L | Letter = letter;
		for (let next = this.#now.get(keyOf(at)); next; next = this.#now.get(keyOf(at))) at = next;
		return at;
	}
	#drop(units: Unit[]) {
		for (const u of units) {
			const item = itemAt(this.#doc, u);
			if (!item || item.deleted) continue;
			if (u.el) removeFrom(u.el);
			else u.text!.delete(this.#indexOf(u), 1);
		}
	}
	/** Takes out a line of ours that has nothing left in it, and what held it if that is empty now. */
	#prune(el: Y.XmlElement, to: Y.XmlElement | null): void {
		const { parent } = el;
		if (el._item!.deleted || holdsAny(el) || !this.#isOurs(idOf(el._item!))) return;
		if (to && isLine(el)) this.all.push(...lineTo(el, idOf(to._item!)));
		if (parent instanceof Y.XmlElement && !holdsAny(parent) && this.#isOurs(idOf(parent._item!)))
			return this.#prune(parent, to);
		if (parent instanceof Y.XmlElement && parent.length < 2) return;
		removeFrom(el);
	}

	#lineAt(letter: Letter): Y.XmlElement | null {
		let at = itemAt(this.#doc, letter);
		while (at) {
			const el = elementOf(at);
			if (el && isLine(el)) return el;
			at = (at.parent as Y.AbstractType<unknown>)._item;
		}
		return null;
	}
	/** How many letters come before one in its text. */
	#indexOf(letter: Letter): number {
		const item = itemAt(this.#doc, letter)!;
		let n = 0;
		for (let at = (item.parent as Y.XmlText)._start; at && at !== item; at = at.right)
			if (!at.deleted && at.countable) n += at.length;
		return n + letter.clock - item.id.clock;
	}

	/** Writes some of a line again beside a letter, or a picture, that is somewhere else. */
	#put(run: Unit[], to: Letter, side: Side) {
		const item = itemAt(this.#doc, to)!;
		const el = elementOf(item);
		let at: Spot;
		if (el) at = spotBeside(el, side);
		else {
			const text = item.parent as Y.XmlText;
			at = { line: text.parent as Y.XmlElement, text, index: this.#indexOf(to) };
			if (side === 'after') at.index++;
			// What stood at the start of a line doesn't run into a word before it.
			else if (at.index && !isSpace(run[0]) && !run[0].el) {
				const before = plain(text)[at.index - 1];
				if (/\S/.test(before) && /\S/.test(plain(text)[at.index] ?? '')) {
					text.insert(at.index, ' ');
					at.index++;
				}
			}
		}
		this.#write(run, at);
	}
	#write(run: Unit[], at: Spot) {
		const { store, clientID } = this.#doc;
		const isPlain = at.line.nodeName === 'codeBlock' || at.line.nodeName === 'foldTitle';
		for (let i = 0; i < run.length;) {
			const { el, marks } = run[i];
			if (el && !isPlain) {
				const made = this.#copy(el);
				const next = this.#cut(at);
				at.line.insert(next, [made]);
				this.#toHome(run[i++], idOf(made._item!));
				at = spotBeside(made, 'after');
				continue;
			}
			let to = i + 1;
			while (to < run.length && !el && !run[to].el && run[to].marks === marks) to++;
			const some = run.slice(i, to);
			const says = el
				? at.line.nodeName === 'codeBlock' && el.nodeName === 'hardBreak'
					? '\n'
					: ' '
				: some.map((u) => u.char).join('');
			if (!at.text) {
				at.text = new Y.XmlText();
				at.line.insert(at.index, [at.text]);
				at.index = 0;
			}
			const from = Y.getState(store, clientID);
			at.text.insert(at.index, says, isPlain ? {} : { ...unmarked(at.text), ...marks });
			at.index += says.length;
			const structs = store.clients.get(clientID)!;
			for (let k = Y.findIndexSS(structs, from), n = 0; k < structs.length; k++) {
				const item = structs[k];
				if (!(item instanceof Y.Item) || !(item.content instanceof Y.ContentString)) continue;
				for (let c = Math.max(0, from - item.id.clock); c < item.length && n < some.length; c++)
					this.#toHome(some[n++], { client: clientID, clock: item.id.clock + c });
			}
			if (el?.nodeName === 'image') this.#under(at.line, el);
			i = to;
		}
	}
	/** A picture that can't be in a line, under it. */
	#under(line: Y.XmlElement, el: Y.XmlElement) {
		const own = new Y.XmlElement('paragraph');
		own.insert(0, [this.#copy(el)]);
		insertBeside(line, 'after', own);
	}
	/** The place in a line for something that is no letter: a text is cut in two there. */
	#cut(at: Spot): number {
		if (!at.text) return at.index;
		const { text, index } = at;
		const place = at.line.toArray().indexOf(text);
		if (!index) return place;
		if (index === text.length || this.#isLate) return place + 1;
		const rest = unitsOf(at.line).filter((u) => u.text === text && !u.gone);
		const tail = new Y.XmlText();
		at.line.insert(place + 1, [tail]);
		this.#write(rest.slice(index), { line: at.line, text: tail, index: 0 });
		text.delete(index, text.length - index);
		return place + 1;
	}
	#copy(el: Y.XmlElement): Y.XmlElement {
		const made = new Y.XmlElement(el.nodeName);
		for (const [key, item] of el._map)
			if (this.#wasThere(item) && item.countable)
				made.setAttribute(key, item.content.getContent()[item.length - 1] as string);
		return made;
	}

	/** Writes again what was in a text that is gone, in the line it was in. */
	#again(line: Y.XmlElement, run: Unit[]) {
		const text = itemAt(this.#doc, run[0])!.parent as Y.XmlText;
		for (const way of ['left', 'right'] as const)
			for (let item = (text._item ?? null) && text._item![way]; item; item = item[way]) {
				if (item.deleted || !(item.content instanceof Y.ContentType)) continue;
				const by = item.content.type;
				const side = way === 'left' ? 'after' : 'before';
				if (by instanceof Y.XmlElement) return this.#write(run, spotBeside(by, side));
				if (by instanceof Y.XmlText)
					return this.#write(run, { line, text: by, index: way === 'left' ? by.length : 0 });
			}
		this.#write(run, { line, text: null, index: 0 });
	}
	/** Writes a line again whose words were beside nothing that is anywhere now. */
	#whole(line: Y.XmlElement, run: Unit[]) {
		const home = this.moves.lineHome(idOf(line._item!)) ?? this.#textHome(line);
		const to = home && elementOf(itemAt(this.#doc, home));
		if (to && isLine(to)) {
			// The line was empty, and this is what became of it.
			this.#lines.set(line, to);
			const text = to.get(0);
			return this.#write(run, {
				line: to,
				text: text instanceof Y.XmlText ? text : null,
				index: 0
			});
		}
		const made = this.#copy(line);
		this.#place(line, made);
		this.#lines.set(line, made);
		this.#write(run, { line: made, text: null, index: 0 });
		this.all.push(...lineTo(line, idOf(made._item!)));
	}
	#textHome(line: Y.XmlElement): Letter | null {
		for (let item = line._start; item; item = item.right) {
			const home = this.moves.lineHome(idOf(item));
			if (home && !same(home, idOf(item))) return home;
		}
		return null;
	}
	/** Puts a drawing or the like back whose list or quote was written again without it. */
	#block(el: Y.XmlElement) {
		const made = this.#copy(el);
		this.#place(el, made);
		const { parent } = made._item!;
		this.all.push([
			idOf(el._item!),
			{
				...idOf(made._item!),
				type: (parent as Y.AbstractType<unknown>)._item
					? idOf((parent as Y.AbstractType<unknown>)._item!)
					: null
			}
		]);
		this.moved.add(keyOf(idOf(el._item!)));
	}

	/** Puts a line in beside what became of the one next to it. */
	#place(line: Y.XmlElement, made: Y.XmlElement) {
		let level = line;
		const { parent } = line;
		const ownItem = isItem(parent) && !leftLine(line);
		if (ownItem) level = parent as Y.XmlElement;
		for (let isUp = false; ; isUp = true) {
			for (const [way, side] of [
				['left', 'after'],
				['right', 'before']
			] as const)
				for (let item = level._item![way]; item; item = item[way]) {
					const el = elementOf(item);
					const by = el && this.#blockHome(el);
					if (!by) continue;
					const own = ownItem && !isUp ? itemOf(by) : null;
					if (!own) return insertBeside(by, side, made);
					const li = new Y.XmlElement(own.nodeName);
					if (own.nodeName === 'taskItem') li.setAttribute('checked', false as never);
					li.insert(0, [made]);
					return insertBeside(own, side, li);
				}
			if (!(level.parent instanceof Y.XmlElement)) break;
			level = level.parent;
		}
		this.frag.insert(this.frag.length, [made]);
	}
	/** What became of a block: itself, or the line its first words are in. */
	#blockHome(el: Y.XmlElement): Y.XmlElement | null {
		if (!el._item!.deleted) return el;
		let found: Y.XmlElement | null = null;
		const look = (line: Y.XmlElement) => {
			if (found) return;
			found = this.#lines.get(line) ?? null;
			for (const u of found ? [] : unitsOf(line)) {
				const home = this.moves.home(u);
				if (home) return void (found = this.#lineAt(home));
			}
			const home = found ? null : this.moves.lineHome(idOf(line._item!));
			if (home) found = elementOf(itemAt(this.#doc, home));
		};
		if (isLine(el)) look(el);
		else linesIn(el, look);
		return found;
	}
}

/** A place in a line: in a text, or among what it holds. */
interface Spot {
	line: Y.XmlElement;
	text: Y.XmlText | null;
	index: number;
}
function spotBeside(el: Y.XmlElement, side: Side): Spot {
	const line = el.parent as Y.XmlElement;
	const all = line.toArray();
	const at = all.indexOf(el);
	const next = all[side === 'after' ? at + 1 : at - 1];
	if (next instanceof Y.XmlText)
		return { line, text: next, index: side === 'after' ? 0 : next.length };
	return { line, text: null, index: side === 'after' ? at + 1 : at };
}
const plain = (text: Y.XmlText) =>
	(text.toDelta() as { insert: unknown }[])
		.map((d) => (typeof d.insert === 'string' ? d.insert : ' '))
		.join('');
/** Every format a text has anywhere, taken off. */
function unmarked(text: Y.XmlText): Record<string, null> {
	const out: Record<string, null> = {};
	for (let item = text._start; item; item = item.right)
		if (!item.deleted && item.content instanceof Y.ContentFormat) out[item.content.key] = null;
	return out;
}
/** Whether there is anything in a block but empty lines. */
function holdsAny(el: Y.XmlElement): boolean {
	return el
		.toArray()
		.some((c) =>
			c instanceof Y.XmlText
				? c.length > 0
				: c instanceof Y.XmlElement && (c._start || isLine(c) ? holdsAny(c) : true)
		);
}
function removeFrom(el: Y.XmlElement) {
	const parent = el.parent as Y.XmlFragment;
	const at = parent.toArray().indexOf(el);
	if (at >= 0) parent.delete(at, 1);
}
/** Whether another line comes before one in what holds it. */
const leftLine = (line: Y.XmlElement) => {
	for (let item = line._item!.left; item; item = item.left) if (elementOf(item)) return true;
	return false;
};
function itemOf(el: Y.XmlElement): Y.XmlElement | null {
	for (let at: unknown = el; at instanceof Y.XmlElement; at = at.parent) if (isItem(at)) return at;
	return null;
}
/** Puts a block in beside another, in what a list or a table needs around it. */
function insertBeside(by: Y.XmlElement, side: Side, el: Y.XmlElement) {
	const holder = by.parent as Y.XmlFragment | Y.XmlElement;
	const name = holder instanceof Y.XmlElement ? holder.nodeName : null;
	if (name && ITEMS[name] && !isItem(el)) {
		const li = new Y.XmlElement(ITEMS[name]);
		if (ITEMS[name] === 'taskItem') li.setAttribute('checked', false as never);
		// Only words can come first in it.
		li.insert(0, isLine(el) && el.nodeName !== 'paragraph' ? [new Y.XmlElement('paragraph')] : []);
		li.insert(li.length, [el]);
		el = li;
	} else if (name && !ITEMS[name] && !HOLDS.test(name)) {
		// A row, or a column among others: in the nearest line in it.
		const lines: Y.XmlElement[] = [];
		linesIn(by, (line, item) => void (item.deleted || lines.push(line)));
		const line = side === 'after' ? lines.at(-1) : lines[0];
		if (line) return insertBeside(line, side, el);
	}
	const at = holder.toArray().indexOf(by);
	holder.insert(side === 'after' || by.nodeName === 'foldTitle' ? at + 1 : at, [el]);
}

/** Letters that somebody typed in a line which is not there any more, and what they were typed at. */
export interface Stray extends Letter {
	text: string;
	left: Letter | null;
	right: Letter | null;
}
/** What is left to whoever has the note open, should the one it is up to not come back soon. */
export interface Left {
	fresh: Move[];
	strays: Stray[];
}
export interface Followed {
	/** Whether a letter went along with a line. */
	isMoved: (letter: Letter) => boolean;
	/** Whether any did. */
	isAny: boolean;
	left: Left;
}

/**
 * Begins to follow what somebody else's changes move. Call it before they are put in, and
 * what it returns after, in the same transaction. That says which of our letters went along,
 * or null if nothing was moved by anyone. `mine` tells whose letters are looked after here.
 */
export function following(
	frag: Y.XmlFragment,
	mine: (client: number) => boolean
): (tr: Y.Transaction, update: ReturnType<typeof Y.decodeUpdate>) => Followed | null {
	const moves = Moves.of(frag);
	return (tr, update) => {
		const fresh = moves.read();
		if (!moves.size) return null;
		const strays = straysOf(frag, moves, mine, tr, update);
		if (!fresh.length) {
			const isAny = false;
			return strays.length ? { isMoved: () => false, isAny, left: { fresh, strays } } : null;
		}
		const meeting = new Meeting(frag, moves, fresh, mine, tr);
		meeting.run();
		return {
			isMoved: (l) => meeting.moved.has(keyOf(l)),
			isAny: meeting.moved.size > 0,
			left: { fresh, strays }
		};
	};
}

/** Other people's letters that are gone by an update, or came with it for a line that was gone, unknown to whoever deleted it. */
function straysOf(
	frag: Y.XmlFragment,
	moves: Moves,
	mine: (client: number) => boolean,
	tr: Y.Transaction,
	{ structs, ds }: ReturnType<typeof Y.decodeUpdate>
): Stray[] {
	const { store } = frag.doc!;
	const out: Stray[] = [];
	const look = (item: Y.Item, from = 0) => {
		const { client } = item.id;
		if (!(item.content instanceof Y.ContentString) || mine(client)) return;
		if (Y.isDeleted(ds, item.id)) return;
		const clock = item.id.clock + from;
		out.push({
			client,
			clock,
			text: item.content.str.slice(from),
			left: from ? { client, clock: clock - 1 } : item.origin,
			right: item.rightOrigin
		});
	};
	const had = (client: number) => tr.beforeState.get(client) ?? 0;
	Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
		if (item instanceof Y.Item && item.id.clock < had(item.id.client)) look(item);
	});
	for (const s of structs)
		if (s instanceof Y.Item && s.id.clock + s.length > had(s.id.client)) {
			const now: unknown = Y.getItem(store, s.id);
			if (now instanceof Y.Item ? now.deleted : true)
				look(s, Math.max(0, had(s.id.client) - s.id.clock));
		}
	// A line that was deleted for good says nothing of its letters.
	const known = new Set(out.map(keyOf));
	const goes = (l: Letter | null) =>
		!!l && (moves.next(l).length > 0 || known.has(keyOf(l)) || out.some((s) => within(s, l)));
	return out.some((s) => [s.left, s.right].some((l) => l && moves.next(l).length))
		? out.filter((s) => goes(s.left) || goes(s.right))
		: [];
}
const within = (s: Stray, l: Letter) =>
	s.client === l.client && l.clock >= s.clock && l.clock < s.clock + s.text.length;

/**
 * A while after changes came: sees to what they left behind that nobody else has. Then those
 * who wrote it are away, or have a version of the app that does not.
 */
export function seeTo(frag: Y.XmlFragment, all: Left[]) {
	frag.doc!.transact((tr) => {
		const moves = Moves.of(frag);
		const fresh = moves.besides(all.flatMap((x) => x.fresh));
		if (fresh.length) new Meeting(frag, moves, fresh, () => true, tr, true).run();
		moves.read();
		const meeting = new Meeting(frag, moves, [], () => true, tr, true);
		meeting.bring(all.flatMap((x) => x.strays));
		meeting.end();
	});
}

/**
 * What a copy of a live text has gained since `before`, as an update for the text it was made
 * of, which may have changed since: what was written among words that are elsewhere by now
 * goes there.
 */
export function gainedBy(copy: Y.XmlFragment, before: Uint8Array, text: Y.XmlFragment): Uint8Array {
	const [from, to] = [copy.doc!, text.doc!];
	const known = movesOf(copy);
	let isBehind = false;
	movesOf(text).forEach((_, key) => (isBehind ||= !known.has(key)));
	if (!isBehind) return Y.encodeStateAsUpdate(from, before);
	const both = new Y.Doc();
	Y.applyUpdate(both, Y.encodeStateAsUpdate(from));
	both.transact((tr) => {
		const name = Y.findRootTypeKey(copy);
		const follow = following(both.getXmlFragment(name), (client) => client === from.clientID);
		const theirs = Y.encodeStateAsUpdate(to, Y.encodeStateVector(both));
		Y.applyUpdate(both, theirs);
		follow(tr, Y.decodeUpdate(theirs));
		tr.local = true;
	});
	const update = Y.encodeStateAsUpdate(both, Y.encodeStateVector(to));
	both.destroy();
	return update;
}
