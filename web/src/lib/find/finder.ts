// Search on this device. It looks through the notes of the device's own copy, so
// it works offline, and finds nothing the copy doesn't hold: a note moved out of
// sight is gone from both at once. What each note says is read and folded once and
// kept beside its row, for as long as there is that row: a change makes another.
// Reading 5,000 notes of 2,000 words takes under half a second, and looking
// through them under 50 ms, so there is no index of words. Both are done in
// short stretches with the page let in between, so typing never waits.
import { untrack } from 'svelte';
import { session } from '../session.svelte';
import { isFrom } from '../sync/deviceClock';
import { engine } from '../sync/engine.svelte';
import type { Replica, Row } from '../sync/replica.svelte';
import { dayOf, dayStart, firstOfWeek } from './days';
import { around, bestLine, foldLines, type Part } from './excerpt';
import { fold } from './fold';
import { inOrder, plan, rank, type About, type Around, type Filter, type Found } from './match';
import type { Term } from './query';
import { fieldLines, readNames, readText, textLines } from './read';

/** How long it works before it lets the page in, and after how long it says what it has so far. */
export const STRETCH = 8;
const SOON = 80;
/** How long what was read is kept after the last search: it takes up as much room as the notes. */
const KEPT = 5 * 60_000;

export interface Asked {
	terms: Term[];
	filters: Filter[];
}

interface Read {
	names?: string;
	tags?: string;
	text?: string;
}
let ofNotes = new WeakMap<Row, Read>();
let ofFields = new WeakMap<Row, string>();
/** Texts typed here that the server has not written yet, by the last thing typed. */
let typed = new WeakMap<Row, { rows: number; body: string }>();
let forget: ReturnType<typeof setTimeout> | undefined;

function keep() {
	clearTimeout(forget);
	forget = setTimeout(() => {
		ofNotes = new WeakMap();
		ofFields = new WeakMap();
		typed = new WeakMap();
	}, KEPT);
}

const words = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function readOf(row: Row): Read {
	let read = ofNotes.get(row);
	if (!read) ofNotes.set(row, (read = {}));
	return read;
}
const namesOf = (row: Row): string =>
	(readOf(row).names ??= readNames({
		title: words(row.values.title),
		body: words(row.values.body),
		aliases: list(row.values.aliases),
		day: words(row.values.day)
	}));

const fieldOf = (row: Row) => ({
	name: words(row.values.name),
	kind: words(row.values.kind),
	value: words(row.values.value)
});
function aboutText(replica: Replica, row: Row): string {
	const read = readOf(row);
	read.tags ??= fold(
		list(row.values.tags)
			.map((t) => `#${t}`)
			.join('\n')
	);
	const fields = replica.fieldRows(row.id);
	if (!fields.length) return read.tags;
	return [
		read.tags,
		...fields.map((f) => {
			let said = ofFields.get(f);
			if (said === undefined) ofFields.set(f, (said = fold(fieldLines(fieldOf(f)).join('\n'))));
			return said;
		})
	].join('\n');
}

/**
 * The last thing typed in a note that its text lacks, or undefined when it has all of
 * it. What comes from elsewhere comes with the text it made.
 */
function ahead(replica: Replica, row: Row): Row | undefined {
	const last = replica.lastTyped(row.id);
	const typedHere = last && isFrom(last.clocks.data, engine.device);
	return typedHere && last.clocks.data > (row.clocks.body ?? '') ? last : undefined;
}

/** A note's text: the row's own, or when it lacks something typed, what its document says. */
export function bodyOf(replica: Replica, row: Row): string {
	const last = ahead(replica, row);
	return (last && typed.get(last)?.body) ?? words(row.values.body);
}

/** Its text folded, read from its document first if need be. */
async function textOf(replica: Replica, row: Row): Promise<string> {
	const last = ahead(replica, row);
	if (!last) return (readOf(row).text ??= readText(words(row.values.body)));
	const rows = replica.noteUpdates(row.id);
	const had = typed.get(last);
	if (had?.rows !== rows.length) {
		try {
			const { textOfRows } = await import('./unsent');
			typed.set(last, { rows: rows.length, body: textOfRows(rows) });
		} catch (err) {
			console.warn('Preston: what was typed in a note could not be read to search it:', err);
		}
	}
	return readText(typed.get(last)?.body ?? words(row.values.body));
}

/** Who last changed a note: the server says, but for what was written here since. */
const changedBy = (replica: Replica, row: Row): string =>
	isFrom(replica.noteClock(row.id), engine.device)
		? (engine.user ?? '')
		: words(row.values.changed_by) || words(row.values.created_by);

export const timeOf = (clock: string | undefined) => Number(clock?.slice(0, 13) ?? 0);

/** What a note is filtered by, worked out as it is asked. */
const aboutNote = (replica: Replica, row: Row): About => ({
	subnotebookId: typeof row.values.subnotebook_id === 'string' ? row.values.subnotebook_id : null,
	tags: list(row.values.tags),
	createdBy: words(row.values.created_by),
	made: timeOf(row.clocks.created_by),
	get changedBy() {
		return changedBy(replica, row);
	},
	get changed() {
		return timeOf(replica.noteClock(row.id));
	}
});

/** Those who made or last changed a note that is on this device, by name. */
export function peopleIn(ws: string, replica: Replica): { id: string; name: string }[] {
	const ids = new Set<string>();
	for (const row of replica.liveNotes())
		for (const id of [words(row.values.created_by), words(row.values.changed_by)])
			if (id) ids.add(id);
	return [...ids]
		.map((id) => ({ id, name: session.nameOf(ws, id) }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** The subnotebooks on this device, archived ones too, in their order. */
export const placesIn = (replica: Replica): { id: string; name: string }[] =>
	[...replica.subnotebooks(), ...replica.archivedSubnotebooks()].map(({ id, name }) => ({
		id,
		name
	}));

function aroundOf(ws: string, replica: Replica, asked: Asked): Around {
	const now = new Date();
	return {
		places: placesIn(replica),
		people: asked.terms.some((t) => t.op === 'by') ? peopleIn(ws, replica) : [],
		me: engine.user ?? '',
		dayStart,
		today: dayOf(now),
		week: firstOfWeek(now)
	};
}

/** Lets the page have its turn, and says whether to go on. */
export function turn(): Promise<void> {
	const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
	return scheduler?.yield?.() ?? new Promise((done) => setTimeout(done));
}

export interface Hit extends Found {
	row: Row;
}

/**
 * Looks through a notebook, and hands over the notes that were found, the best
 * first: once when it is done, and before that what there is so far if it takes long.
 */
export async function find(
	ws: string,
	asked: Asked,
	onfound: (hits: Hit[], done: boolean) => void,
	stop: AbortSignal
): Promise<void> {
	const replica = untrack(() => engine.replica(ws));
	if (!replica) return onfound([], true);
	keep();
	const [wanted, rows] = untrack(() => [
		plan(asked.terms, asked.filters, aroundOf(ws, replica, asked)),
		replica.liveNotes()
	]);
	const began = performance.now();
	let since = began;
	let told = false;
	const hits: Hit[] = [];
	const tell = (done: boolean) => {
		told = true;
		// It may have gone while the page had its turn.
		onfound(untrack(() => hits.filter((h) => replica.isLive(h.id))).sort(inOrder), done);
	};
	/** Lets the page in if it is time to. False when nobody waits for this any more. */
	const goOn = async () => {
		if (performance.now() - since < STRETCH) return true;
		if (!told && hits.length && performance.now() - began > SOON) tell(false);
		await turn();
		since = performance.now();
		return !stop.aborted;
	};
	const look = async (row: Row) => {
		const text = await textOf(replica, row);
		const how = rank({ names: namesOf(row), about: aboutText(replica, row), text }, wanted);
		if (how) add(row, how);
	};
	const add = (row: Row, how: number) =>
		hits.push({ id: row.id, row, rank: how, changed: timeOf(replica.noteClock(row.id)) });

	const { words: all, without, takes } = wanted;
	// Those whose names have all of it come first.
	const later: Row[] = [];
	for (const row of rows) {
		if (!(await goOn())) return;
		if (!untrack(() => takes(aboutNote(replica, row)))) continue;
		if (!all.length && !without.length) add(row, 1);
		else if (all.every((w) => namesOf(row).includes(w))) await untrack(() => look(row));
		else later.push(row);
	}
	for (const row of later) {
		if (!(await goOn())) return;
		await untrack(() => look(row));
	}
	tell(true);
}

/** Reads what has not been read yet, so that the first search finds it done. */
export async function readAhead(ws: string, stop: AbortSignal): Promise<void> {
	const replica = untrack(() => engine.replica(ws));
	if (!replica) return;
	keep();
	let since = performance.now();
	for (const row of untrack(() => replica.liveNotes())) {
		if (performance.now() - since > STRETCH) {
			await turn();
			since = performance.now();
		}
		if (stop.aborted) return;
		namesOf(row);
		await untrack(() => textOf(replica, row));
	}
}

/** The words of a search that a note is found by, folded. */
export const wordsOf = (terms: Term[]): string[] =>
	terms
		.filter((t) => t.op === 'words' && !t.not)
		.map((t) => fold(t.value))
		.filter(Boolean);

/**
 * What is shown of a note that was found: the words around the first match in its
 * text, else its field or other name that matches, else what the text starts with.
 */
export function excerptOf(replica: Replica, row: Row, found: string[]): Part[] {
	const text = textLines(bodyOf(replica, row));
	const named = !words(row.values.title).trim();
	const fields = replica.fieldRows(row.id).flatMap((f) => fieldLines(fieldOf(f)));
	for (const lines of [text, fields, list(row.values.aliases)]) {
		const best = found.length ? bestLine(foldLines(lines), found) : -1;
		if (best >= 0) return around(lines[best], found);
	}
	// Its first line is its name already when it has no title.
	return around(text[named ? 1 : 0] ?? '', []);
}
