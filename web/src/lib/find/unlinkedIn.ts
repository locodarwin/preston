// The places where the notes on this device name one without a link to it. Search finds
// the notes that have the name, so a note that is out of sight is in neither.
import { untrack } from 'svelte';
import { engine } from '../sync/engine.svelte';
import type { Row } from '../sync/replica.svelte';
import { aroundPlace, type Part } from './excerpt';
import { bodyOf, find, STRETCH, turn, type Hit } from './finder';
import { fold } from './fold';
import { linesApart, namesToFind, placesIn, saidAt, type ShownPlace } from './unlinked';

export interface Unlinked {
	key: string;
	/** The note it is in. */
	id: string;
	row: Row;
	/** Which it is of all such places in that note, and how many there are. */
	place: ShownPlace;
	count: number;
	/** What it says there, folded, and with what is around it. */
	words: string;
	parts: Part[];
}

/** What was found in a note's text, by its row: it is looked through again only when it changes. */
const known = new WeakMap<Row, { names: string; body: string; places: Unlinked[] }>();

/** All of them, those in the note that was changed last first, or null when it was stopped. */
export async function unlinkedIn(
	ws: string,
	id: string,
	stop: AbortSignal
): Promise<Unlinked[] | null> {
	const replica = untrack(() => engine.replica(ws));
	const note = untrack(() => (replica?.isLive(id) ? replica.note(id) : null));
	if (!replica || !note) return [];
	const names = namesToFind(note);
	const hits = new Map<string, Hit>();
	for (const name of names) {
		const terms = [{ op: 'words' as const, value: name, not: false }];
		await find(ws, { terms, filters: [] }, (all) => all.forEach((h) => hits.set(h.id, h)), stop);
		if (stop.aborted) return null;
	}
	hits.delete(id);
	const out: Unlinked[] = [];
	let since = performance.now();
	for (const { row } of [...hits.values()].sort((a, b) => b.changed - a.changed)) {
		if (performance.now() - since > STRETCH) {
			await turn();
			if (stop.aborted) return null;
			since = performance.now();
		}
		const body = untrack(() => bodyOf(replica, row));
		let had = known.get(row);
		if (had?.names !== names.join('\n') || had.body !== body) {
			had = { names: names.join('\n'), body, places: placesOf(row, body, names) };
			known.set(row, had);
		}
		out.push(...had.places);
	}
	return out;
}

function placesOf(row: Row, body: string, names: string[]): Unlinked[] {
	const lines = linesApart(body);
	const places = placesIn(lines, names);
	return places.map(({ line, from, to }, nth) => {
		const { text } = lines[line];
		return {
			...{ key: `${row.id} ${nth}`, id: row.id, row, count: places.length },
			place: { names, nth, said: saidAt(lines, places[nth]) },
			words: fold(text.slice(from, to)),
			parts: aroundPlace(text, from, to)
		};
	});
}
