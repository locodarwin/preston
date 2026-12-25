// A field that changed elsewhere while someone has it open here: both changes in one text,
// and the cursor where it was in it.
import { tokens, wordDiff } from './wordDiff';

/** A stretch of a text that was replaced: nothing of it, where something was only put in. */
interface Part {
	from: number;
	to: number;
	put: string;
	/** Where that is in the text it was put in. */
	at: number;
	/** Whether it began and ended as a word does: after a space, and before one. */
	begins: boolean;
	ends: boolean;
	/** Where it is a part of a word that was changed: that word. */
	word?: Part;
}

const isSpace = (text: string | undefined) => !/\S/.test(text ?? '');

function parts(before: string, after: string): Part[] {
	const out: Part[] = [];
	let at = 0;
	let there = 0;
	let open: { from: number; at: number } | undefined;
	const close = () => {
		if (!open) return;
		let [from, to, start, end] = [open.from, at, open.at, there];
		open = undefined;
		const part = (): Part => {
			let [begins, ends] = [isSpace(after[start - 1]), isSpace(after[end])];
			if (start === end) begins = ends = begins || ends;
			return { from, to, put: after.slice(start, end), at: start, begins, ends };
		};
		let word: Part | undefined;
		// Letters put into a word, or taken out of it, and nothing else, are just those.
		let [first, last] = [0, 0];
		const most = Math.min(to - from, end - start);
		while (first < most && before[from + first] === after[start + first]) first++;
		while (last < most - first && before[to - 1 - last] === after[end - 1 - last]) last++;
		if (first + last === most && most) {
			word = part();
			[from, to, start, end] = [from + first, to - last, start + first, end - last];
			// Not half of a letter that is two.
			if (/[\uD800-\uDBFF]/.test(after[start - 1] ?? ''))
				[from, to, start, end] = [from - 1, to - 1, start - 1, end - 1];
		}
		// Words put in begin with the space before them, where it may as well be that one.
		if (from === to && !isSpace(after[start])) {
			let by = 0;
			while (
				start + by > 0 &&
				after[start + by - 1] === after[end + by - 1] &&
				!isSpace(after[start + by])
			)
				by--;
			if (!isSpace(after[start + by])) {
				by = 0;
				while (
					end + by < after.length &&
					after[start + by] === after[end + by] &&
					!isSpace(after[start + by])
				)
					by++;
			}
			if (isSpace(after[start + by]))
				[from, to, start, end] = [from + by, to + by, start + by, end + by];
		}
		out.push({ ...part(), word });
	};
	for (const { kind, text } of wordDiff(before, after)) {
		if (kind === 'same') close();
		else open ??= { from: at, at: there };
		if (kind !== 'added') at += text.length;
		if (kind !== 'removed') there += text.length;
	}
	close();
	return out;
}

/** Whether two changes both took out some of the same. */
const overlap = (p: Part, q: Part) => Math.max(p.from, q.from) < Math.min(p.to, q.to);

/** A stretch of a text, by where it begins and ends. */
export type Stretch = [from: number, to: number];

/** What two people made of one text, and where a place in the one of them is in it. */
export interface Merged {
	text: string;
	/** After the letter it was after, or, `ahead`, before the one it was before. */
	place: (at: number, ahead?: boolean) => number;
}

/**
 * What two people made of one text, in one. What either took out is out and what either put
 * in is in, theirs first where both wrote in the same place. `own` is what whoever wrote mine
 * had typed of the text before: what they put right after that goes on from it, so theirs
 * comes after it.
 */
export function merged(before: string, mine: string, theirs: string, own?: Stretch): Merged {
	const [mineAlone, theirsAlone] = [parts(before, mine), parts(before, theirs)];
	// Of a word that the other took out there is all or nothing.
	const wholeBy = (others: Part[]) => (p: Part) =>
		p.word && others.some((q) => overlap(p.word!, q)) ? p.word : p;
	const my = mineAlone.map(wholeBy(theirsAlone));
	const their = theirsAlone.map(wholeBy(mineAlone));
	// Of the spaces after what was typed last theirs come after all.
	if (own)
		for (const p of their) {
			const n = own[1] - p.from;
			if (p.to > p.from || n <= 0 || p.from <= own[0] || !isSpace(p.put.slice(0, n))) continue;
			if (before.slice(p.from, own[1]) !== p.put.slice(0, n)) continue;
			p.put = p.put.slice(n) + p.put.slice(0, n);
			p.from = p.to = own[1];
			[p.begins, p.ends] = [true, isSpace(p.put.at(-1)) || isSpace(before[p.from])];
		}
	const all = [...their, ...my];
	const isOut = (at: number) => all.some((p) => p.from <= at && at < p.to);
	/** Whether it goes on from what is before it, or is one with the word after it. */
	const order = (p: Part) => {
		if (p.to > p.from) return 2;
		if (own && my.includes(p) && own[0] < p.from && p.from <= own[1]) return -1;
		if (!isSpace(p.put[0]) && !isSpace(before[p.from - 1])) return -1;
		return isSpace(p.put.at(-1)) || isSpace(before[p.from]) ? 0 : 1;
	};
	let out = '';
	/** Where each letter of mine is in it. */
	const places: (number | undefined)[] = [];
	/** Whether a word ended here in one of them, so that the next letter begins another. */
	let isEnd = false;
	const put = (text: string, at: number | undefined, begins = false) => {
		if ((isEnd || begins) && /\S$/.test(out) && /^\S/.test(text)) out += ' ';
		if (at !== undefined) for (let i = 0; i < text.length; i++) places[at + i] = out.length + i;
		out += text;
		isEnd = false;
	};
	/** How much further on mine is than the text before. */
	let by = 0;
	for (let at = 0; at <= before.length; at++) {
		// What was only put in goes before what stands for other words there.
		const here = all.filter((p) => p.from === at).sort((x, y) => order(x) - order(y));
		// The same words sent twice are there once. With `own` it is known what is new.
		const isTwice = (p: Part, i: number) =>
			!own &&
			here.some(
				(q, k) => k !== i && q.put.startsWith(p.put) && (q.put.length > p.put.length || k < i)
			);
		const puts = here.filter((p, i) => p.put && !isTwice(p, i));
		for (const [i, p] of puts.entries()) {
			put(p.put, my.includes(p) ? p.at : undefined, p.begins || i > 0);
			isEnd = p.ends;
		}
		isEnd ||= here.some((p) => !p.put && p.ends);
		for (const p of here) if (my.includes(p)) by += p.put.length - (p.to - p.from);
		if (at < before.length && !isOut(at)) put(before[at], at + by);
	}
	return {
		text: out,
		place: (at, ahead) => {
			if (ahead) {
				for (let i = at; i < mine.length; i++) if (places[i] !== undefined) return places[i]!;
				return out.length;
			}
			// After the spaces that follow the last letter: someone's words may be before the last of them.
			let i = at - 1;
			while (i >= 0 && places[i] !== undefined && isSpace(mine[i])) i--;
			let spaces = at - 1 - i;
			while (i >= 0 && places[i] === undefined) i--;
			let to = i < 0 ? 0 : places[i]! + 1;
			// The rest of a word that it was at the end of.
			if (i === at - 1 && to && isSpace(mine[at]))
				while (!isSpace(out[to - 1]) && !isSpace(out[to])) to++;
			while (spaces-- > 0 && to < out.length && isSpace(out[to])) to++;
			return to;
		}
	};
}

/** The text of that alone. */
export function mergeWords(before: string, mine: string, theirs: string, own?: Stretch): string {
	if (mine === before || mine === theirs) return theirs;
	return theirs === before ? mine : merged(before, mine, theirs, own).text;
}

const words = (text: string) => tokens(text).filter((t) => /\S/.test(t));

/**
 * What a word that was taken out counts for, against one that was put in. Two people who write
 * at once put in far more than they take out, and a wrong guess the other way loses words.
 */
const OUT = 3;

/** How much was changed to make one text of the other. */
export function apart(before: string, after: string): number {
	let n = 0;
	for (const { kind, text } of wordDiff(before, after))
		if (kind !== 'same') n += words(text).length * (kind === 'removed' ? OUT : 1);
	return n;
}

/** That much or less, soon known: it goes by which words there are, and not by their order. */
function apartAtLeast(before: string, after: string): number {
	const over = new Map<string, number>();
	for (const w of words(before)) over.set(w, (over.get(w) ?? 0) + 1);
	for (const w of words(after)) over.set(w, (over.get(w) ?? 0) - 1);
	return [...over.values()].reduce((sum, n) => sum + (n > 0 ? n * OUT : -n), 0);
}

/**
 * Which of these texts another was made from, by its place among them: the one that was
 * changed least. The order of the words counts, as any two texts have "the" and "and" in
 * common. Of two that are as near it is the first, as the words that came after it are then
 * taken for new, and stay.
 */
export function madeFrom(texts: readonly string[], text: string): number {
	let [at, least] = [0, Infinity];
	const near = texts.map((one, i) => ({ one, i, some: apartAtLeast(one, text) }));
	for (const { one, i, some } of near.sort((a, b) => a.some - b.some || a.i - b.i)) {
		if (some > least) break;
		const n = apart(one, text);
		if (n < least || (n === least && i < at)) [at, least] = [i, n];
	}
	return at;
}

/** Where a place in a text is once the text is another. */
export function placeIn(before: string, after: string, at: number): number {
	let by = 0;
	for (const p of parts(before, after)) {
		if (p.from > at) break;
		if (p.from === at && p.to === at)
			return at + by + (isSpace(before[at - 1]) ? 0 : p.put.search(/\s|$/));
		if (p.to >= at)
			return p.to === at
				? p.from + by + p.put.length
				: p.from + by + Math.min(at - p.from, p.put.length);
		by += p.put.length - (p.to - p.from);
	}
	return at + by;
}

/** A field as whoever writes in it left it, and as it has been shown since. */
interface Shown {
	text: string;
	start: number;
	end: number;
	now: string;
	at: [number, number];
}
const shown = new WeakMap<object, Shown>();

/** How a field was left, where that is not how it is shown now. */
function leftAs(field: HTMLInputElement | HTMLTextAreaElement): Shown | undefined {
	const last = shown.get(field);
	const { value, selectionStart, selectionEnd } = field;
	const isLeft =
		last?.now === value && last.at[0] === selectionStart && last.at[1] === selectionEnd;
	return isLeft ? last : undefined;
}

/**
 * Where the cursor goes in a field that is to show another text, if that is to go by how the
 * person left it: the field may show less for a moment as devices catch up with each other,
 * and what comes back then would be behind a cursor that was moved with that.
 */
export function backTo(
	field: HTMLInputElement | HTMLTextAreaElement,
	text: string
): number | undefined {
	const had = leftAs(field);
	if (!had || had.text === field.value) return undefined;
	return text === had.text ? had.start : placeIn(had.text, text, had.start);
}

/** Shows another text in a field, with the cursor or what is selected where it was, or at `to`. */
export function showIn(
	field: HTMLInputElement | HTMLTextAreaElement | undefined,
	text: string,
	to?: number
) {
	if (!field || (field.value === text && to === undefined)) return;
	if (field.ownerDocument.activeElement !== field) {
		field.value = text;
		return;
	}
	const { value, selectionDirection, scrollTop, scrollLeft } = field;
	const start = field.selectionStart ?? value.length;
	const end = field.selectionEnd ?? value.length;
	const had = leftAs(field) ?? { text: value, start, end };
	const place = (at: number) => to ?? (text === had.text ? at : placeIn(had.text, text, at));
	if (value !== text) field.value = text;
	field.setSelectionRange(place(had.start), place(had.end), selectionDirection ?? undefined);
	const at: [number, number] = [
		field.selectionStart ?? text.length,
		field.selectionEnd ?? text.length
	];
	shown.set(field, { ...had, now: text, at });
	[field.scrollTop, field.scrollLeft] = [scrollTop, scrollLeft];
}
