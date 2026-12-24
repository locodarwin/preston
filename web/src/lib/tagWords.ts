// What is done with tags where they are typed, changed and listed, beside what every page
// needs of them (tags.ts).
import { isInside, tagKey, type TagCount } from './tags';

/** The most characters in a tag. */
export const MAX_TAG = 100;

const PART = /^[\p{L}\p{M}\p{N}_-]+$/u;
const NOT_IN_PART = /[^\p{L}\p{M}\p{N}_-]+/gu;

const long = (tag: string) => [...tag].length > MAX_TAG;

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
