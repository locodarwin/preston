// The tags a person looks for in the command palette. Loaded on the first query there.
import { score } from './search';
import { tagKey, type TagCount } from './tags';

/** The ten that match best what was typed, with or without the #, as the palette shows them. */
export function findTags(tags: ReadonlyMap<string, TagCount>, query: string) {
	const q = tagKey(query.trim().replace(/^#/, ''));
	if (!q) return [];
	return [...tags.values()]
		.map((t) => ({ t, s: score(t.key, q) }))
		.filter((f) => f.s > 0)
		.sort((a, b) => b.s - a.s || b.t.notes - a.t.notes)
		.slice(0, 10)
		.map(({ t, s }) => ({
			id: `t:${t.key}`,
			tag: t.tag,
			title: `#${t.tag}`,
			hint: `Tag, ${t.notes.toLocaleString('en-US')} ${t.notes === 1 ? 'note' : 'notes'}`,
			s
		}));
}
