// What a tag is. It is only its name, kept on the notes and templates that have it: letters and digits
// of any language, - and _, with a slash between a tag and one inside it (house/roof is in
// house). The server has the same rules (server/internal/syncer/tags.go), and
// shared/tag-vectors.json holds both to them. Every page loads this file: what only typing,
// changing or listing tags needs is in tagWords.ts.

/** The most tags on a note. */
export const MAX_TAGS = 50;

/**
 * A tag as it is compared: each character made a capital and then small, one at a time,
 * as the server does. One that takes several characters to write so stays as it is.
 */
export function tagKey(tag: string): string {
	let out = '';
	for (const c of tag) {
		const up = c.toUpperCase();
		const low = ([...up].length === 1 ? up : c).toLowerCase();
		out += [...low].length === 1 ? low : low[0];
	}
	return out;
}

export const sameTag = (a: string, b: string): boolean => tagKey(a) === tagKey(b);

/** Whether a tag is another or inside it. */
export function isInside(tag: string, other: string): boolean {
	const [a, b] = [tagKey(tag), tagKey(other)];
	return a === b || a.startsWith(`${b}/`);
}

export const hasTag = (tags: string[], tag: string): boolean => tags.some((t) => sameTag(t, tag));

/** Tags with those of others they lack after them, as many as a note can have. */
export const joinTags = (tags: string[], more: string[]): string[] =>
	[...tags, ...more.filter((t) => !hasTag(tags, t))].slice(0, MAX_TAGS);

/** A tag there is, with how many notes have it. */
export interface TagCount {
	/** Its whole name, as the oldest note that has it writes it. */
	tag: string;
	key: string;
	/** How many notes have it or one inside it, each once, and how many have it itself. */
	notes: number;
	own: number;
}

/**
 * The tags on some notes, given the oldest first, with those that tags are inside, by their
 * keys. Those on templates are there too, but a template is no note and is not counted.
 */
export function countTags(
	notes: Iterable<{ tags: string[] }>,
	templates: Iterable<{ tags: string[] }> = []
): Map<string, TagCount> {
	const out = new Map<string, TagCount>();
	/** Counts each of these as one, or as none. */
	const add = (all: Iterable<{ tags: string[] }>, one: number) => {
		for (const { tags } of all) {
			const counted = new Set<TagCount>();
			for (const tag of tags) {
				let at = -1;
				do {
					at = tag.indexOf('/', at + 1);
					const name = at < 0 ? tag : tag.slice(0, at);
					const key = tagKey(name);
					let count = out.get(key);
					if (!count) out.set(key, (count = { tag: name, key, notes: 0, own: 0 }));
					if (!counted.has(count)) count.notes += one;
					counted.add(count);
					if (at < 0) count.own += one;
				} while (at >= 0);
			}
		}
	};
	add(notes, 1);
	add(templates, 0);
	return out;
}
