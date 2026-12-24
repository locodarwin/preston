// A field that changed elsewhere while someone has it open here: both changes in one text,
// and the cursor where it was in it.
import { tokens, wordDiff } from './wordDiff';

/** A stretch of a text that was replaced: nothing of it, where something was only put in. */
interface Part {
	from: number;
	to: number;
	put: string;
	/** Whether it began and ended as a word does: after a space, and before one. */
	begins: boolean;
	ends: boolean;
}

function parts(before: string, after: string): Part[] {
	const out: Part[] = [];
	let at = 0;
	let there = 0;
	let open: Part | undefined;
	const isApart = (i: number) => !/\S/.test(after[i] ?? '');
	const close = () => {
		if (!open) return;
		open.ends = isApart(there);
		if (!open.put) open.begins = open.ends = open.begins || open.ends;
		open = undefined;
	};
	for (const { kind, text } of wordDiff(before, after)) {
		if (kind === 'same') {
			close();
			at += text.length;
			there += text.length;
			continue;
		}
		if (!open)
			out.push((open = { from: at, to: at, put: '', begins: isApart(there - 1), ends: true }));
		if (kind === 'added') {
			open.put += text;
			there += text.length;
		} else open.to = at += text.length;
	}
	close();
	return out;
}

/**
 * What two people made of one text, in one. What either took out is out and what either put
 * in is in, theirs first where both wrote in the same place.
 */
export function mergeWords(before: string, mine: string, theirs: string): string {
	if (mine === before || mine === theirs) return theirs;
	if (theirs === before) return mine;
	const all = [...parts(before, theirs), ...parts(before, mine)];
	const isOut = (at: number) => all.some((p) => p.from <= at && at < p.to);
	let out = '';
	/** Whether a word ended here in one of them, so that the next letter begins another. */
	let isEnd = false;
	const put = (text: string, begins = false) => {
		if ((isEnd || begins) && /\S$/.test(out) && /^\S/.test(text)) out += ' ';
		out += text;
		isEnd = false;
	};
	for (let at = 0; at <= before.length; at++) {
		// What was only put in goes before what stands for other words there.
		const here = all
			.filter((p) => p.from === at)
			.sort((x, y) => Number(x.to > x.from) - Number(y.to > y.from));
		const isTwice = (p: Part, i: number) =>
			here.some(
				(q, k) => k !== i && q.put.startsWith(p.put) && (q.put.length > p.put.length || k < i)
			);
		const puts = here.filter((p, i) => p.put && !isTwice(p, i));
		for (const [i, p] of puts.entries()) {
			put(p.put, p.begins || i > 0);
			isEnd = p.ends;
		}
		isEnd ||= here.some((p) => !p.put && p.ends);
		if (at < before.length && !isOut(at)) put(before[at]);
	}
	return out;
}

const words = (text: string) => tokens(text).filter((t) => /\S/.test(t));

/**
 * What a word that was taken out counts for, against one that was put in. Two people who write
 * at once put in far more than they take out, and a wrong guess the other way loses words.
 */
const OUT = 3;

/** How much was changed to make one text of the other. */
function apart(before: string, after: string): number {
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
		if (p.from > at || (p.from === at && p.to === at)) break;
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

/**
 * Shows another text in a field, with the cursor or what is selected where it was. That goes
 * by where the person had it: a field may show less for a moment as devices catch up with
 * each other, and what comes back then would be behind a cursor that was moved with that.
 */
export function showIn(field: HTMLInputElement | HTMLTextAreaElement | undefined, text: string) {
	if (!field || field.value === text) return;
	if (field.ownerDocument.activeElement !== field) {
		field.value = text;
		return;
	}
	const { value, selectionDirection, scrollTop, scrollLeft } = field;
	const start = field.selectionStart ?? value.length;
	const end = field.selectionEnd ?? value.length;
	const last = shown.get(field);
	const isLeft = last?.now === value && last.at[0] === start && last.at[1] === end;
	const had = isLeft ? last : { text: value, start, end };
	const place = (at: number) => (text === had.text ? at : placeIn(had.text, text, at));
	field.value = text;
	field.setSelectionRange(place(had.start), place(had.end), selectionDirection ?? undefined);
	const at: [number, number] = [
		field.selectionStart ?? text.length,
		field.selectionEnd ?? text.length
	];
	shown.set(field, { ...had, now: text, at });
	[field.scrollTop, field.scrollLeft] = [scrollTop, scrollLeft];
}
