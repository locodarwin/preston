// Which notes a search finds, and in which order. The server does the same
// (server/internal/find/match.go), and shared/search-vectors.json holds the two
// to the same answers.
import { squeeze } from '../noteName';
import { fold, placeIn, startsWord } from './fold';
import type { Term } from './query';
import type { Folded } from './read';

/** What was picked beside the words. IDs, so that a new name changes nothing. */
export type Filter =
	| { kind: 'in'; id: string | null }
	| { kind: 'tag'; tag: string }
	| { kind: 'by'; id: string }
	| {
			kind: 'date';
			on: 'changed' | 'made';
			/** One of these, or the days from and to, both in it. */
			when?: 'today' | 'week' | 'month';
			from?: string | null;
			to?: string | null;
	  };

/** What a note is filtered by. Times are in milliseconds. */
export interface About {
	subnotebookId: string | null;
	tags: string[];
	createdBy: string;
	changedBy: string;
	made: number;
	changed: number;
}

/** What names, days and places are in a search, for whoever searches. */
export interface Around {
	/** The subnotebooks they see, without Unfiled. */
	places: { id: string; name: string }[];
	people: { id: string; name: string }[];
	me: string;
	/** When a day starts where they are; `later` days after it. */
	dayStart: (day: string, later?: number) => number;
	/** Today where they are, and the first day of this week. */
	today: string;
	week: string;
}

export interface Plan {
	/** What has to be there, folded, and what must not. */
	words: string[];
	without: string[];
	/** Whether a note is among those the filters leave. */
	takes: (note: About) => boolean;
}

/** Those a name typed after in: or by: is about: with that very name, or else with a word that begins so. */
function named<T extends { name: string }>(all: T[], typed: string): T[] {
	const wanted = fold(typed);
	const names = all.map((one) => ({ one, name: fold(squeeze(one.name)) }));
	const same = names.filter((n) => n.name === wanted);
	return (same.length ? same : names.filter((n) => placeIn(n.name, wanted) === 2)).map(
		(n) => n.one
	);
}

export function plan(terms: Term[], filters: Filter[], around: Around): Plan {
	const words: string[] = [];
	const without: string[] = [];
	const checks: ((note: About) => boolean)[] = [];
	for (const { op, value, not } of terms) {
		let check: ((note: About) => boolean) | null = null;
		if (op === 'words') {
			const folded = fold(value);
			if (folded) (not ? without : words).push(folded);
		} else if (op === 'tag') {
			check = hasTag(value);
		} else if (op === 'in') {
			const all = [{ id: null, name: 'Unfiled' }, ...around.places];
			const ids = new Set<string | null>(named(all, value).map((p) => p.id));
			check = (n) => ids.has(n.subnotebookId);
		} else if (op === 'by') {
			const all = [{ id: around.me, name: 'me' }, ...around.people];
			const ids = new Set(named(all, value).map((p) => p.id));
			check = (n) => ids.has(n.createdBy) || ids.has(n.changedBy);
		} else {
			const start = around.dayStart(value);
			check = op === 'after' ? (n) => n.changed >= start : (n) => n.changed < start;
		}
		if (check) checks.push(not ? (n) => !check(n) : check);
	}
	for (const f of filters) checks.push(picked(f, around));
	return { words, without, takes: (note) => checks.every((c) => c(note)) };
}

function hasTag(tag: string): (note: About) => boolean {
	const wanted = fold(tag);
	return (n) => n.tags.some((t) => fold(t) === wanted || fold(t).startsWith(`${wanted}/`));
}

function picked(f: Filter, around: Around): (note: About) => boolean {
	switch (f.kind) {
		case 'in':
			return (n) => n.subnotebookId === f.id;
		case 'tag':
			return hasTag(f.tag);
		case 'by':
			return (n) => n.createdBy === f.id || n.changedBy === f.id;
		case 'date': {
			const { today, week, dayStart } = around;
			const first = { today, week, month: `${today.slice(0, 8)}01` }[f.when ?? 'today'];
			const from = f.when ? first : f.from;
			const start = from ? dayStart(from) : -Infinity;
			const end = !f.when && f.to ? dayStart(f.to, 1) : Infinity;
			return (n) => n[f.on] >= start && n[f.on] < end;
		}
	}
	// From a later version: what it would leave out is not known here.
	return () => false;
}

/**
 * How well a note has the words, or 0 when it does not: 7 is called just that, 6 begins
 * with it, 5 has every word at the start of one in its names, 4 has every word in them,
 * 3 has some at the start of one in them, 2 has every word at the start of one
 * somewhere, and 1 is any other.
 */
export function rank(note: Folded, plan: Pick<Plan, 'words' | 'without'>): number {
	for (const w of plan.without)
		if (note.names.includes(w) || note.about.includes(w) || note.text.includes(w)) return 0;
	if (!plan.words.length) return 1;
	let inNames = true;
	let startsInNames = true;
	let someStart = false;
	let starts = true;
	for (const w of plan.words) {
		const named = placeIn(note.names, w);
		inNames &&= named > 0;
		startsInNames &&= named === 2;
		someStart ||= named === 2;
		if (named === 2) continue;
		const about = placeIn(note.about, w);
		const best = about === 2 ? 2 : Math.max(about, placeIn(note.text, w));
		if (!named && !best) return 0;
		starts &&= best === 2;
	}
	const all = plan.words.join(' ');
	if (note.names.includes(`\n${all}\n`)) return 7;
	if (note.names.includes(`\n${all}`)) return 6;
	if (startsInNames) return 5;
	if (inNames) return 4;
	if (someStart) return 3;
	return starts ? 2 : 1;
}

export interface Found {
	id: string;
	rank: number;
	changed: number;
}

/** The best first, then the newest, and those alike in both by ID. */
export const inOrder = (a: Found, b: Found): number =>
	b.rank - a.rank || b.changed - a.changed || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The first place in a folded line where one of the words is, at the start of a word if any is. */
export function firstIn(line: string, words: string[]): { at: number; length: number } | null {
	let best: { at: number; length: number; starts: boolean } | null = null;
	for (const w of words) {
		for (let at = line.indexOf(w); at >= 0; at = line.indexOf(w, at + 1)) {
			const starts = startsWord(line, at);
			if (!best || (starts && !best.starts) || (starts === best.starts && at < best.at))
				best = { at, length: w.length, starts };
			if (starts) break;
		}
	}
	return best && { at: best.at, length: best.length };
}
