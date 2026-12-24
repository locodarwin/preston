// What a filter of search says on its chip.
import { formatDate } from '../../dates';
import type { Filter } from '../../find/match';
import { UNFILED } from '../../notes';
import { session } from '../../session.svelte';
import { engine } from '../../sync/engine.svelte';

const WHEN = { today: 'today', week: 'this week', month: 'this month' };

export function sayFilter(f: Filter, ws: string): string {
	switch (f.kind) {
		case 'in':
			// One in the trash, or out of this person's sight, is told of the same way.
			return f.id === null
				? UNFILED
				: (engine.replica(ws)?.subnotebook(f.id)?.name ?? 'A subnotebook that is gone');
		case 'tag':
			return `#${f.tag}`;
		case 'by':
			return session.nameOf(ws, f.id);
		case 'date': {
			const on = f.on === 'made' ? 'Made' : 'Changed';
			if (f.when) return `${on} ${WHEN[f.when]}`;
			const [from, to] = [f.from, f.to].map((d) => d && formatDate(d));
			if (from && from === to) return `${on} ${from}`;
			if (from && to) return `${on} ${from} to ${to}`;
			return from ? `${on} since ${from}` : to ? `${on} until ${to}` : `${on} any time`;
		}
	}
	return 'Something newer';
}

/** What a search looks for, in a line: its words as they were typed, and its filters. */
export const saySearch = (s: { query: string; filters: Filter[] }, ws: string): string =>
	[s.query.trim(), ...s.filters.map((f) => sayFilter(f, ws))].filter(Boolean).join(' · ') ||
	'Every note';
