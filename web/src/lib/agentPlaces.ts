// What an API token or a bot reaches: places in notebooks, as the pages that choose them
// have them. Null is every notebook of its person, now and later, which only a token has.
import type { Schemas } from './api/client';

export type Place = Schemas['AgentPlace'];

/** The whole notebook, the person's Unfiled there, and what belongs to the notebook itself. */
export const ALL = 'all';
export const UNFILED = 'unfiled';
export const SHARED = 'shared';

export const placesOfToken = (t: Schemas['ApiToken']): Place[] | null =>
	t.notebookIds
		? [...t.notebookIds.map((notebookId) => ({ notebookId, place: ALL })), ...(t.places ?? [])]
		: null;

export const has = (value: Place[], notebookId: string, place: string) =>
	value.some((p) => p.notebookId === notebookId && p.place === place);

/** The places with one put in or taken out. The whole of a notebook takes the place of its parts. */
export function toggled(value: Place[], notebookId: string, place: string, on: boolean): Place[] {
	const rest = value.filter(
		(p) => p.notebookId !== notebookId || (p.place !== place && (place !== ALL || !on))
	);
	return on ? [...rest, { notebookId, place }] : rest;
}

/** How a token's places are sent: neither field with anything in it is all of them. */
export function reachBody(value: Place[] | null): { notebookIds: string[]; places: Place[] } {
	return {
		notebookIds: (value ?? []).filter((p) => p.place === ALL).map((p) => p.notebookId),
		places: (value ?? []).filter((p) => p.place !== ALL)
	};
}

export interface Reach {
	/** What a list shows. */
	text: string;
	/** The notebooks' names, for hover text; empty when the text names them. */
	title: string;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What is reached, in words for a list. */
export function reachOf(value: Place[] | null, nameOf: (id: string) => string): Reach {
	if (!value) return { text: 'All your notebooks', title: '' };
	if (!value.length) return { text: 'Nothing', title: '' };
	const names = (list: Place[]) =>
		[...new Set(list.map((p) => nameOf(p.notebookId)))].sort((a, b) => a.localeCompare(b));
	const whole = value.filter((p) => p.place === ALL);
	const parts = value.filter((p) => p.place !== ALL);
	const said = [];
	if (whole.length)
		said.push(whole.length === 1 ? names(whole)[0]! : count(whole.length, 'notebook'));
	const within = names(parts);
	if (parts.length)
		said.push(`${count(parts.length, 'place')}${within.length === 1 ? ` in ${within[0]}` : ''}`);
	const named = whole.length <= 1 && within.length <= 1;
	return { text: said.join(' and '), title: named ? '' : names(value).join(', ') };
}
