// What a tag is. It is only its name, kept on the notes and templates that have it: letters and digits
// of any language, - and _, with a slash between a tag and one inside it (house/roof is in
// house). The server has the same rules (server/internal/syncer/tags.go), and
// shared/tag-vectors.json holds both to them.

/** The most tags on a note, and characters in one. */
export const MAX_TAGS = 50;
export const MAX_TAG = 100;

const PART = /^[\p{L}\p{M}\p{N}_-]+$/u;
const NOT_IN_PART = /[^\p{L}\p{M}\p{N}_-]+/gu;

const long = (tag: string) => [...tag].length > MAX_TAG;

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

/** Whether a tag is one the server takes. */
export const isTag = (tag: string): boolean =>
	!long(tag) && tag === tag.normalize('NFC') && tag.split('/').every((part) => PART.test(part));

/**
 * What someone typed as a tag, or empty when there is none in it: without the # it is
 * shown with, with - for spaces, and without what no tag holds.
 */
export function cleanTag(typed: string): string {
	const tag = typed
		.normalize('NFC')
		.split('/')
		.map((part) => part.trim().replace(/\s+/g, '-').replace(NOT_IN_PART, ''))
		.filter(Boolean)
		.join('/');
	return long(tag) ? [...tag].slice(0, MAX_TAG).join('').replace(/\/$/, '') : tag;
}

/** Whether a tag is another or inside it. */
export function isInside(tag: string, other: string): boolean {
	const [a, b] = [tagKey(tag), tagKey(other)];
	return a === b || a.startsWith(`${b}/`);
}

export const hasTag = (tags: string[], tag: string): boolean => tags.some((t) => sameTag(t, tag));

/** Tags with those of others they lack after them, as many as a note can have. */
export function joinTags(tags: string[], more: string[]): string[] {
	const out = [...tags];
	for (const tag of more) if (out.length < MAX_TAGS && !hasTag(out, tag)) out.push(tag);
	return out;
}

/**
 * A note's tags with one of them, and those inside it, under another name, or off for ''.
 * One that the note then has twice stays as it was before, where it was.
 */
export function tagsChangedTo(tags: string[], from: string, to: string): string[] {
	const depth = from.split('/').length;
	const has = new Set(tags.filter((t) => !isInside(t, from)).map(tagKey));
	const out: string[] = [];
	for (const tag of tags) {
		if (!isInside(tag, from)) {
			out.push(tag);
			continue;
		}
		if (!to) continue;
		const now = [to, ...tag.split('/').slice(depth)].join('/');
		if (has.has(tagKey(now))) continue;
		has.add(tagKey(now));
		out.push(now);
	}
	return out;
}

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
	count(out, notes, true);
	count(out, templates, false);
	return out;
}

function count(out: Map<string, TagCount>, all: Iterable<{ tags: string[] }>, areNotes: boolean) {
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
				if (areNotes && !counted.has(count)) {
					counted.add(count);
					count.notes++;
				}
				if (areNotes && at < 0) count.own++;
			} while (at >= 0);
		}
	}
}

const byWords = new Intl.Collator('en-US', { numeric: true });

/** Tags as a tree is read: by name, each followed by those inside it. */
export function inTree(tags: Iterable<TagCount>): TagCount[] {
	const parts = new Map<TagCount, string[]>();
	for (const t of tags) parts.set(t, t.key.split('/'));
	return [...parts.keys()].sort((a, b) => {
		const [x, y] = [parts.get(a)!, parts.get(b)!];
		for (let i = 0; i < Math.min(x.length, y.length); i++) {
			const by = byWords.compare(x[i], y[i]) || (x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0);
			if (by) return by;
		}
		return x.length - y.length;
	});
}

/** Tags in a sentence: #a, #b and #c. */
export function listTags(tags: string[]): string {
	const shown = tags.map((t) => `#${t}`);
	return shown.length < 3
		? shown.join(' and ')
		: `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}
