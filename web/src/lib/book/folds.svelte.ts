// Parts and chapters folded away in a project's contents, remembered on this
// device: which ones a person has open is about the screen in front of them.
import { SvelteSet } from 'svelte/reactivity';

const KEY = 'preston.contents.folded';
/** How many are remembered, the latest of them. */
const KEEP = 1000;

function read(): string[] {
	try {
		const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
		return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
	} catch {
		return [];
	}
}

const folded = new SvelteSet<string>(read());

export const folds = {
	has: (id: string) => folded.has(id),
	set(id: string, on: boolean) {
		if (on === folded.has(id)) return;
		if (on) folded.add(id);
		else folded.delete(id);
		try {
			localStorage.setItem(KEY, JSON.stringify([...folded].slice(-KEEP)));
		} catch {
			// Kept for this visit only.
		}
	}
};
