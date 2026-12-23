// What an API token reaches, in words for its list: every notebook of its
// person, one by name, or how many, with their names on hover.

export interface Reach {
	/** What the list shows. */
	text: string;
	/** The notebooks' names, for hover text; empty when the text names them. */
	title: string;
}

/** ids are the notebooks a token reaches, or undefined for all of them now and later. */
export function reachOf(ids: string[] | undefined, nameOf: (id: string) => string): Reach {
	if (!ids) return { text: 'All your notebooks', title: '' };
	if (!ids.length) return { text: 'No notebook', title: '' };
	const names = ids.map(nameOf).sort((a, b) => a.localeCompare(b));
	if (names.length === 1) return { text: names[0]!, title: '' };
	return { text: `${names.length} notebooks`, title: names.join(', ') };
}

/** What a reach is sent as: an empty list for all of them. */
export const reachBody = (value: string[] | null): string[] => value ?? [];
