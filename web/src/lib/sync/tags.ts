// What the app does with tags: put on notes and templates, taken off them, and changed on
// all that have them. Each is ordinary edits of notes, together in one step, so it works offline
// and one undo reverses it. No note's title or text is touched.
import { isLocked } from '../noteLock';
import { mayEdit } from '../subnotebookRole';
import { hasTag, isInside, MAX_TAGS, sameTag, tagKey } from '../tags';
import { isTag, MAX_TAG, tagsChangedTo } from '../tagWords';
import { replicaOf } from './data';
import { engine } from './engine.svelte';
import type { Note } from './entities';

/** What a change of some notes' tags did, and what reverses exactly that. */
export interface Retagged {
	/** How many notes it changed. */
	changed: number;
	/** How many it left, for they are locked or this person may only read them. */
	kept: number;
	/** How many it left for having as many tags as a note can. */
	full: number;
	done: Promise<unknown>;
	undo: () => Promise<boolean>;
}

/** Whether this person can change a note's tags as it is. */
export const mayTag = (ws: string, note: Note): boolean =>
	!isLocked(note) && mayEdit(ws, note.subnotebookId);

/** A tag as the notes here have it already, or as much of it as they do. */
export function asWritten(ws: string, tag: string): string {
	const there = replicaOf(ws).tags();
	const parts = tag.split('/');
	for (let n = parts.length; n; n--) {
		const known = there.get(tagKey(parts.slice(0, n).join('/')));
		if (known) return [known.tag, ...parts.slice(n)].join('/');
	}
	return tag;
}

function retag(ws: string, changes: Map<string, string[]>, templates?: Map<string, string[]>) {
	const step = engine.track(() =>
		engine.together(ws, () => {
			for (const [id, tags] of changes) void engine.mutate(ws, 'note', id, { tags });
			for (const [id, tags] of templates ?? [])
				void engine.mutate(ws, 'note_template', id, { tags });
		})
	);
	return { changed: changes.size, ...step };
}

/** Tags with one more or, with on false, without just that one; or why they stay as they are. */
export function withTag(
	ws: string,
	tags: string[],
	tag: string,
	on: boolean
): string[] | 'same' | 'full' {
	if (hasTag(tags, tag) === on) return 'same';
	if (!on) return tags.filter((t) => !sameTag(t, tag));
	return tags.length >= MAX_TAGS ? 'full' : [...tags, asWritten(ws, tag)];
}

/** What a tag did to one thing that is no note in a list: a template, or a quick note. */
export const retagged = (
	what: string[] | 'same' | 'full',
	step: Pick<Retagged, 'done' | 'undo'> = { done: Promise.resolve(), undo: async () => false }
): Retagged => ({
	changed: Array.isArray(what) ? 1 : 0,
	kept: 0,
	full: what === 'full' ? 1 : 0,
	...step
});

/** Puts a tag on a template, for the notes made from it after, or takes just that one off. */
export function setTemplateTag(ws: string, id: string, tag: string, on: boolean): Retagged {
	const template = replicaOf(ws).template(id);
	const tags = template ? withTag(ws, template.tags, tag, on) : 'same';
	if (!Array.isArray(tags)) return retagged(tags);
	return retagged(
		tags,
		engine.track(() => engine.mutate(ws, 'note_template', id, { tags }))
	);
}

/** Puts a tag on notes, or with on false takes just that one off them. */
export function setTag(ws: string, noteIds: Iterable<string>, tag: string, on: boolean): Retagged {
	const replica = replicaOf(ws);
	const changes = new Map<string, string[]>();
	let [kept, full] = [0, 0];
	for (const id of noteIds) {
		const note = replica.note(id);
		const tags = note ? withTag(ws, note.tags, tag, on) : 'same';
		if (!note || tags === 'same') continue;
		if (!mayTag(ws, note)) kept++;
		else if (tags === 'full') full++;
		else changes.set(id, tags);
	}
	return { ...retag(ws, changes), kept, full };
}

/** What changing a tag on every note would do. */
export interface TagPlan {
	from: string;
	/** What it is called after, or empty when it is taken off. */
	to: string;
	/** What the tags of each note that changes become. */
	changes: Map<string, string[]>;
	/** And those of each template, which are the whole notebook's: who sees them may change them. */
	templates: Map<string, string[]>;
	/** How many more notes have it that this person can't change. */
	kept: number;
	/** Whether there is such a tag already, so that the two become one. */
	merges: boolean;
	/** Why it can't be done, or empty. */
	wrong: string;
}

/**
 * Plans calling a tag, with those inside it, something else on every note this person
 * can change and every template, or for '' taking them off. Nothing is done until doPlan.
 */
export function planTagChange(ws: string, from: string, to: string): TagPlan {
	const replica = replicaOf(ws);
	const itself = to !== '' && sameTag(from, to);
	const plan: TagPlan = {
		from,
		// Another tag that is there is taken as it is written; its own capitals may change.
		to: to && !itself ? asWritten(ws, to) : to,
		changes: new Map(),
		templates: new Map(),
		kept: 0,
		merges: to !== '' && !itself && replica.tags().has(tagKey(to)),
		wrong: ''
	};
	if (to && !isTag(to))
		plan.wrong = 'A tag has letters, digits, - and _, with / for one inside another.';
	else if (to && !itself && isInside(to, from)) plan.wrong = 'A tag cannot go inside itself.';
	if (plan.wrong) return plan;
	/** What some tags become, or null when they stay as they are. */
	const changed = (had: string[]) => {
		if (!had.some((t) => isInside(t, from))) return null;
		const tags = tagsChangedTo(had, from, plan.to);
		return tags.length === had.length && tags.every((t, i) => t === had[i]) ? null : tags;
	};
	const add = (to: Map<string, string[]>, id: string, tags: string[]) => {
		if (!tags.every(isTag))
			plan.wrong = `One of the tags inside it would be longer than ${MAX_TAG} characters.`;
		to.set(id, tags);
	};
	for (const note of replica.taggedNotes()) {
		const tags = changed(note.tags);
		if (!tags) continue;
		if (mayTag(ws, note)) add(plan.changes, note.id, tags);
		else plan.kept++;
	}
	for (const template of replica.templates()) {
		const tags = changed(template.tags);
		if (tags) add(plan.templates, template.id, tags);
	}
	return plan;
}

/** How many notes and templates, in words: "3 notes and 1 template". */
export function howMany(notes: number, templates = 0): string {
	const words = (n: number, what: string) =>
		n ? `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}` : '';
	return [words(notes, 'note'), words(templates, 'template')].filter(Boolean).join(' and ');
}

/** Does what was planned, as one step. `refused` says how many notes the server left as they were, once it has. */
export function doPlan(ws: string, plan: TagPlan): Retagged & { refused: () => number } {
	const replica = replicaOf(ws);
	/** The tags each note was to lose. */
	const lost = new Map(
		[...plan.changes].map(([id, tags]) => [
			id,
			(replica.note(id)?.tags ?? []).filter((t) => !tags.includes(t))
		])
	);
	const isBack = ([id, tags]: [string, string[]]) =>
		tags.every((t) => replica.note(id)?.tags.includes(t));
	return {
		...retag(ws, plan.changes, plan.templates),
		kept: plan.kept,
		full: 0,
		refused: () => [...lost].filter(isBack).length
	};
}
