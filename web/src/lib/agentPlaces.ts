// What an API token or a bot reaches: places in notebooks, as the pages that choose them
// have them. Null is every notebook of its person, now and later, which only a token has.
import type { Schemas } from './api/client';

export type Place = Schemas['AgentPlace'];

/** A place within one notebook: its kind, and for a subnotebook which one. */
export type Part = Omit<Place, 'notebookId'>;

/** The whole notebook, the person's Unfiled there, and what belongs to the notebook itself. */
export const ALL: Part = { place: 'all' };
export const UNFILED: Part = { place: 'unfiled' };
export const SHARED: Part = { place: 'shared' };
export const subnotebook = (id: string): Part => ({ place: 'subnotebook', subnotebookId: id });

export const same = (a: Part, b: Part) =>
	a.place === b.place && a.subnotebookId === b.subnotebookId;
const isWhole = (p: Part) => p.place === ALL.place;

export const placesOfToken = (t: Schemas['ApiToken']): Place[] | null =>
	t.allNotebooks
		? null
		: [...(t.notebookIds ?? []).map((notebookId) => ({ notebookId, ...ALL })), ...(t.places ?? [])];

export const has = (value: Place[], notebookId: string, part: Part) =>
	value.some((p) => p.notebookId === notebookId && same(p, part));

/** The places with one put in or taken out. The whole of a notebook takes the place of its parts. */
export function toggled(value: Place[], notebookId: string, part: Part, on: boolean): Place[] {
	const rest = value.filter(
		(p) => p.notebookId !== notebookId || (!same(p, part) && !(on && isWhole(part)))
	);
	return on ? [...rest, { notebookId, ...part }] : rest;
}

/** How a token's places are sent. */
export function reachBody(value: Place[] | null): Schemas['TokenReach'] {
	if (!value) return { allNotebooks: true };
	return {
		notebookIds: value.filter(isWhole).map((p) => p.notebookId),
		places: value.filter((p) => !isWhole(p))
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
	const whole = value.filter(isWhole);
	const parts = value.filter((p) => !isWhole(p));
	const said = [];
	if (whole.length)
		said.push(whole.length === 1 ? names(whole)[0]! : count(whole.length, 'notebook'));
	const within = names(parts);
	if (parts.length)
		said.push(`${count(parts.length, 'place')}${within.length === 1 ? ` in ${within[0]}` : ''}`);
	const named = whole.length <= 1 && within.length <= 1;
	return { text: said.join(' and '), title: named ? '' : names(value).join(', ') };
}
