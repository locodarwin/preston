// Whether an edit of some tags only gave one another name. Loaded when an edit of tags is
// taken back, which is seldom.
import { tagsChangedTo } from '../tagWords';

/**
 * What a list of tags was given another name for, when one list is the other with just that
 * done to it (tagsChangedTo): a rename, or a merge. Null for any other change.
 */
export function renamedIn(was: string[], is: string[]): { from: string; to: string } | null {
	const off = was.find((t) => !is.includes(t));
	if (!off) return null;
	const same = (to: string, from: string) => {
		const out = tagsChangedTo(was, from, to);
		return out.length === is.length && out.every((t, i) => t === is[i]);
	};
	for (const on of is) {
		if (was.includes(on)) continue;
		const [from, to] = [off.split('/'), on.split('/')];
		// With others in house, house/roof to home/roof is house to home.
		for (;;) {
			if (same(to.join('/'), from.join('/'))) return { from: from.join('/'), to: to.join('/') };
			if (from.length < 2 || to.length < 2 || from.pop() !== to.pop()) break;
		}
	}
	return null;
}

const tagsIn = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** The tags as one more edit leaves them, when all it did was that; else null. */
export function tagsRenamed(tags: unknown, was: unknown, is: unknown): string[] | null {
	const renamed = renamedIn(tagsIn(was), tagsIn(is));
	return renamed && tagsChangedTo(tagsIn(tags), renamed.from, renamed.to);
}
